// prices: every model rate NOPEEP publishes, side by side with OpenRouter's public price list.
import { getJson } from '../net.mjs';

const OPENROUTER_MODELS = 'https://openrouter.ai/api/v1/models';
const OPENROUTER_ZDR = 'https://openrouter.ai/api/v1/endpoints/zdr';

// OpenRouter quotes USD per token; NOPEEP shows USD per 1M tokens rounded to 4 decimals.
const perMillion = (perToken) => +(Number(perToken || 0) * 1e6).toFixed(4);
const highest = (...xs) => Math.max(...xs.map((x) => Number(x || 0)));

export async function run({ site, report }) {
  report.title(`Model prices: ${site.origin} vs OpenRouter`);
  const textModels = await site.json('/api/models');
  const imageModels = await site.json('/api/images/models', { accept: [404] }).catch(() => null);
  const catalog = (await getJson(OPENROUTER_MODELS)).body.data;
  const zdrLines = (await getJson(OPENROUTER_ZDR)).body.data;

  const byId = new Map(catalog.map((m) => [m.id, m]));
  const zdrById = new Map();
  for (const line of zdrLines) {
    if (!zdrById.has(line.model_id)) zdrById.set(line.model_id, []);
    zdrById.get(line.model_id).push(line);
  }

  // --- chat models: input and output rate ---
  let equal = 0;
  const differ = [];
  const unlisted = [];
  const notZdr = [];
  const extraFees = [];
  let confidentialCount = 0;
  for (const m of textModels) {
    const upstreamId = m.baseId || m.id;
    let source;
    if (m.confidential) {
      confidentialCount++;
      // Confidential routes are pinned to one provider, so the matching line is that provider's own ZDR entry.
      source = (zdrById.get(upstreamId) || []).find((l) => l.provider_name === m.confidential.provider);
      if (!source) notZdr.push(m.id);
    } else {
      source = byId.get(m.id);
      if (!zdrById.has(upstreamId)) notZdr.push(m.id);
    }
    if (!source) {
      unlisted.push(m.id);
      continue;
    }
    const orIn = perMillion(source.pricing?.prompt);
    const orOut = perMillion(source.pricing?.completion);
    if (orIn === Number(m.in) && orOut === Number(m.out)) equal++;
    else differ.push(`${m.id}: NOPEEP $${m.in} / $${m.out}, OpenRouter $${orIn} / $${orOut} per 1M tokens`);
    const req = Number(source.pricing?.request || 0);
    const img = Number(source.pricing?.image || 0);
    if (req > 0 || img > 0) extraFees.push(`${m.id}: ${req > 0 ? `$${req} per request` : ''}${req > 0 && img > 0 ? ', ' : ''}${img > 0 ? `$${img} per input image` : ''}`);
  }
  report.fact('chatModels', textModels.length);
  report.fact('chatRatesEqual', equal);
  report.check(
    differ.length === 0,
    `${equal} of ${textModels.length - unlisted.length} chat model rates equal OpenRouter (input and output, USD per 1M tokens)`,
    differ.slice(0, 25).join('\n') || null,
  );
  if (confidentialCount) report.note(`${confidentialCount} Confidential routes were compared with their provider's own line on the ZDR list.`);
  if (unlisted.length)
    report.skip(`${unlisted.length} NOPEEP model(s) not found on OpenRouter right now`, `${unlisted.slice(0, 10).join(', ')} (OpenRouter's catalog changes; NOPEEP refreshes its list on a timer)`);
  report.check(
    notZdr.length === 0,
    `${textModels.length - notZdr.length} of ${textModels.length} models are on OpenRouter's public Zero Data Retention list`,
    notZdr.slice(0, 15).join(', ') || null,
  );
  if (extraFees.length)
    report.skip(
      `${extraFees.length} model(s) carry a per-request or per-image fee on OpenRouter that NOPEEP's list does not publish`,
      `${extraFees.slice(0, 8).join('\n')}\nThese are included in OpenRouter's usage.cost, which is what each receipt bills.`,
    );

  // --- image models: NOPEEP quotes the highest rate across the model and its ZDR endpoints ---
  if (Array.isArray(imageModels) && imageModels.length) {
    let imgEqual = 0;
    const imgDiffer = [];
    const imgUnlisted = [];
    for (const m of imageModels) {
      const base = byId.get(m.id);
      const lines = zdrById.get(m.id) || [];
      if (!base && !lines.length) {
        imgUnlisted.push(m.id);
        continue;
      }
      const all = [base, ...lines].filter(Boolean).map((x) => x.pricing || {});
      const want = {
        imageOutPerM: perMillion(highest(...all.map((p) => p.image_output))),
        inPerM: perMillion(highest(...all.map((p) => p.prompt))),
        outPerM: perMillion(highest(...all.map((p) => p.completion))),
      };
      const same = Object.keys(want).every((k) => want[k] === Number(m[k]));
      if (same) imgEqual++;
      else imgDiffer.push(`${m.id}: NOPEEP image $${m.imageOutPerM} in $${m.inPerM} out $${m.outPerM}, OpenRouter image $${want.imageOutPerM} in $${want.inPerM} out $${want.outPerM} per 1M`);
    }
    report.check(
      imgDiffer.length === 0,
      `${imgEqual} of ${imageModels.length - imgUnlisted.length} image model rates equal OpenRouter (image output, input, output per 1M tokens; highest ZDR endpoint)`,
      imgDiffer.slice(0, 15).join('\n') || null,
    );
    if (imgUnlisted.length) report.skip(`${imgUnlisted.length} image model(s) not found on OpenRouter right now`, imgUnlisted.join(', '));
  } else {
    report.skip('image model rates', 'the site did not return an image model list');
  }

  report.blank();
  report.note('A listed rate is only the advertised price. What each answer actually costs is the usage.cost');
  report.note('OpenRouter returns for that call; run `receipt <generation-id>` to see one.');
}
