// web: check the build manifest the server publishes, then download the front-end files it lists
// and compare each one with its listed SHA-256.
import { createHash } from 'node:crypto';
import { sleep } from '../net.mjs';

const MAX_BYTES = 5 * 1024 * 1024;
const PAUSE_MS = 150;

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const byteOrder = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');

// Where the site serves a file from web/: pages have clean URLs, everything else keeps its path.
function urlsFor(path) {
  const rel = path.slice('web/'.length);
  if (rel === 'index.html') return ['/'];
  if (rel === '404.html') return ['/404.html'];
  const page = rel.match(/^([a-z0-9-]+)\.html$/);
  if (page) return [`/${page[1]}`];
  return ['/' + encodePath(rel)];
}

export async function run({ site, report, options }) {
  const build = await site.json('/api/build');
  const files = build.files || [];
  report.title(`Front-end files served by ${site.origin}`);
  report.line(`build manifest: ${files.length} files, treeHash ${build.treeHash}${build.commit ? `, commit ${build.commit}` : ', no commit reported'}`);
  report.blank();

  // --- 1. the manifest itself ---
  const sorted = files.every((f, i) => i === 0 || byteOrder(files[i - 1].path, f.path) < 0);
  report.check(sorted, 'manifest is in byte order of path, with no duplicates');
  const manifestText = [...files].sort((a, b) => byteOrder(a.path, b.path)).map((f) => `${f.sha256}  ${f.path}\n`).join('');
  const treeHash = sha256(manifestText);
  report.check(treeHash === build.treeHash, 'treeHash = sha256 of the "sha256  path" lines', treeHash);
  report.check(Number(build.fileCount) === files.length, `fileCount (${build.fileCount}) = number of listed files`);
  report.note('Same as: shasum -a 256 over the files, in `LC_ALL=C sort` order, piped into shasum -a 256 again.');

  // --- 2. every listed web/ file, as served ---
  const web = files.filter((f) => f.path.startsWith('web/'));
  const limit = options.limit ? Math.max(1, Number(options.limit)) : web.length;
  const sample = web.slice(0, limit);
  report.blank();
  report.line(`downloading ${sample.length} of ${web.length} web/ files, one at a time ...`);

  const matched = [];
  const rewritten = [];
  const differ = [];
  const notServed = [];
  const tooLarge = [];
  const failed = [];
  const ogTag = `content="${site.origin}/img/og.png"`;

  for (const f of sample) {
    let got = null;
    let used = null;
    try {
      for (const url of urlsFor(f.path)) {
        used = url;
        got = await site.bytes(url, { maxBytes: MAX_BYTES, gapMs: 0 });
        await sleep(PAUSE_MS);
        if (got.status === 200) break;
      }
    } catch (err) {
      failed.push(`${f.path}: ${err.message}`);
      continue;
    }
    if (got.tooLarge) {
      tooLarge.push(`${f.path} (${(got.size / 1048576).toFixed(1)} MB)`);
      continue;
    }
    if (got.status !== 200) {
      notServed.push(`${f.path} -> ${used} HTTP ${got.status}`);
      continue;
    }
    const hash = sha256(got.bytes);
    if (hash === f.sha256) {
      matched.push(f.path);
      continue;
    }
    // HTML pages are served with the og:image link made absolute. Undo only that one rewrite and compare again.
    if (f.path.endsWith('.html')) {
      const original = got.bytes.toString('utf8').replaceAll(ogTag, 'content="/img/og.png"');
      if (sha256(Buffer.from(original, 'utf8')) === f.sha256) {
        rewritten.push(f.path);
        continue;
      }
    }
    differ.push(`${f.path} -> ${used}: served ${hash.slice(0, 16)}..., listed ${f.sha256.slice(0, 16)}...`);
  }

  report.fact('webFiles', web.length);
  report.fact('checked', sample.length);
  report.fact('matched', matched.length + rewritten.length);
  const checkedCount = sample.length - notServed.length - tooLarge.length - failed.length;
  report.check(
    differ.length === 0,
    `${matched.length + rewritten.length} of ${checkedCount} downloaded files have exactly the listed sha256`,
    differ.join('\n') || null,
  );
  if (rewritten.length)
    report.note(`${rewritten.length} HTML page(s) among them match after the og:image link, which the server makes absolute, is put back to "/img/og.png".`);
  if (notServed.length) report.skip(`${notServed.length} listed file(s) are not served at a public URL`, notServed.join('\n'));
  if (tooLarge.length) report.skip(`${tooLarge.length} file(s) larger than 5 MB were not downloaded`, tooLarge.join('\n'));
  if (failed.length) report.skip(`${failed.length} file(s) could not be fetched`, failed.join('\n'));
  if (sample.length < web.length) report.skip(`${web.length - sample.length} web/ file(s) not checked`, `--limit ${limit} was given`);
  report.blank();
  report.note('The manifest is produced by the server about itself. This command proves that the front-end code your');
  report.note('browser downloads is the code in that manifest; it cannot see the server-side files it lists.');
}
