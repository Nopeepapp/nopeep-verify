// receipt: show what NOPEEP billed for one answer next to the cost OpenRouter recorded for the same generation.
import { fmtUsdMicro } from '../report.mjs';

const ID_SHAPE = /^gen-[A-Za-z0-9-]{6,100}$/;

export async function run({ site, report, args }) {
  const id = args[0];
  if (!id) throw new Error('usage: receipt <generation-id>   (the id looks like gen-1734567890-AbCdEf..., shown with every answer and in your usage export)');
  if (!ID_SHAPE.test(id)) throw new Error(`"${id}" does not look like a generation id (expected gen-...)`);

  report.title(`Receipt ${id}`);
  const { status, body } = await site.jsonWithStatus(`/api/receipt/${encodeURIComponent(id)}`, { accept: [202, 400, 404, 429, 502, 503] });
  if (status === 404) {
    report.skip('receipt', 'no NOPEEP answer has this generation id');
    return;
  }
  if (status === 202) {
    report.skip('receipt', body?.message || 'OpenRouter has not published this record yet; try again in a minute');
    return;
  }
  if (status !== 200) {
    report.skip('receipt', `the site answered HTTP ${status} (${body?.error || 'unknown error'})`);
    return;
  }

  const billedMicro = Math.round(Number(body.nopeep.billedUsd) * 1e6);
  const upstreamMicro = Math.round(Number(body.openrouter.costUsd) * 1e6);
  report.line(`model        ${body.nopeep.model}   via ${body.nopeep.via}   at ${body.nopeep.at}`);
  report.line(`tokens       NOPEEP ${body.nopeep.tokensIn} in / ${body.nopeep.tokensOut} out`);
  report.line(`             OpenRouter ${body.openrouter.tokensPrompt ?? '?'} prompt / ${body.openrouter.tokensCompletion ?? '?'} completion${body.openrouter.tokensReasoning ? ` (${body.openrouter.tokensReasoning} reasoning)` : ''}   provider ${body.openrouter.provider ?? '?'}`);
  report.line(`billed       ${fmtUsdMicro(billedMicro)}`);
  report.line(`OpenRouter   ${Number.isFinite(upstreamMicro) ? fmtUsdMicro(upstreamMicro) : '(no cost reported)'}`);
  report.blank();
  report.fact('billedMicro', billedMicro);
  report.fact('openrouterMicro', upstreamMicro);

  report.check(Number.isFinite(upstreamMicro) && billedMicro === upstreamMicro, 'billed amount = OpenRouter cost, rounded to the micro-dollar');
  if (typeof body.match === 'boolean') report.check(body.match === (billedMicro === upstreamMicro), "the site's own match flag agrees with this comparison");

  report.blank();
  report.note('What you can cross-check yourself:');
  report.note('- the billed amount equals the line for this id in your account usage export and in your balance history;');
  report.note('- the token counts are close to what your client counted for the same request;');
  report.note('- tokens x the rates shown by `prices` lands near the cost (providers can discount cached tokens).');
  report.note("Limit: the OpenRouter record is fetched by NOPEEP's server with NOPEEP's key and passed on. OpenRouter does");
  report.note('not let other accounts read it, so this command cannot fetch it independently.');
}
