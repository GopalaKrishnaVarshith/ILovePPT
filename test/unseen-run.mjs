// Convert independently generated inputs through the normal upload and download UI.
// Usage: node test/unseen-run.mjs [site URL] [--ocr] [--holdback|--precision|--text-precision|--signs|--next-quality|--graphics-batch|--refinement|--feedback] [--network-audit] [--fixture-dir=directory] [--exports=directory] [--cancel] [--cancel-phase=phase] [--retry-after-cancel] [--profile] [--repeat=N] [fixture-id ...]
import { spawn } from 'node:child_process';
import { access, copyFile, mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const url = args[0]?.startsWith('http') ? args.shift() : 'http://127.0.0.1:4188/ILovePPT/';
const suite = ['--precision', '--holdback', '--text-precision', '--signs', '--next-quality', '--graphics-batch', '--refinement', '--feedback', '--enamel-holdback'].find(option => args.includes(option))?.slice(1) ?? '';
const useOcr = args.includes('--ocr') || ['-text-precision', '-signs', '-next-quality', '-refinement', '-enamel-holdback'].includes(suite);
const auditNetwork = args.includes('--network-audit');
const cancelPhase = args.find(value => value.startsWith('--cancel-phase='))?.slice('--cancel-phase='.length);
const cancelSmoke = args.includes('--cancel') || Boolean(cancelPhase);
const retryAfterCancel = args.includes('--retry-after-cancel');
const profileConversion = args.includes('--profile');
const repeat = Number(args.find(value => value.startsWith('--repeat='))?.slice('--repeat='.length) ?? 1);
if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) throw Error('Choose 1 to 20 repeat conversions.');
if (retryAfterCancel && !cancelSmoke) throw Error('--retry-after-cancel requires a cancellation test.');
const outputDir = args.find(value => value.startsWith('--exports='))?.slice('--exports='.length);
const timeoutSeconds = Number(process.env.ILOVEPPT_FIXTURE_TIMEOUT || 300);
if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) throw Error('Invalid fixture timeout.');
const evaluationTimeout = Math.min(timeoutSeconds * 1000, 60000);
const fixtureIds = new Set(args.filter(value => !value.startsWith('--')));
const fixtureDir = args.find(value => value.startsWith('--fixture-dir='))?.slice('--fixture-dir='.length);
const root = fixtureDir ? resolve(fixtureDir) : fileURLToPath(new URL('../test-output/unseen-layouts/', import.meta.url));
const manifest = JSON.parse(await readFile(join(root, `manifest${suite}.json`), 'utf8'));
const fixtures = manifest.filter(({id}) => !fixtureIds.size || fixtureIds.has(id));
if (!fixtures.length) throw Error('No matching fixture IDs.');
if (!(await fetch(url)).ok) throw Error(`App unavailable at ${url}`);
const chrome = process.env.CHROME_BIN || (process.platform === 'win32'
  ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome');
await access(chrome);

async function until(poll, timeout, description) {
  const expires = performance.now() + timeout;
  while (performance.now() < expires) {
    const value = await poll();
    if (value) return value;
    await delay(150);
  }
  throw Error(`Timed out waiting for ${description}.`);
}

function connect(address) {
  const socket = new WebSocket(address);
  let sequence = 0;
  const pending = new Map();
  const events = new Map();
  const ready = new Promise((done, fail) => {
    socket.addEventListener('open', done, {once: true});
    socket.addEventListener('error', fail, {once: true});
  });
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.method) events.get(message.method)?.(message.params, message.sessionId);
    const listener = pending.get(message.id);
    if (!listener) return;
    pending.delete(message.id);
    clearTimeout(listener.timer);
    if (message.error) listener.reject(Error(message.error.message));
    else listener.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const {reject, timer} of pending.values()) {
      clearTimeout(timer);
      reject(Error('Browser connection closed.'));
    }
    pending.clear();
  });
  return {
    on(method, handler) { events.set(method, handler); },
    async call(method, params = {}, sessionId, timeoutMs = 15000) {
      await Promise.race([ready, delay(Math.min(5000, timeoutMs), null, {ref: false}).then(() => {
        throw Error(`Timed out opening Chrome DevTools for ${method}.`);
      })]);
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(Error(`Timed out waiting for Chrome DevTools ${method}.`));
        }, timeoutMs);
        pending.set(id, {resolve, reject, timer});
        try { socket.send(JSON.stringify({id, method, params, sessionId})); }
        catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          reject(error);
        }
      });
    },
    close() { socket.close(); },
  };
}

async function evaluate(page, expression) {
  const reply = await page.call('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true}, undefined, evaluationTimeout);
  if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
  return reply.result.value;
}

async function assessFeedback(page, fixture, destination) {
  const state = await evaluate(page, `(() => {
    const feedback = document.querySelector('.feedback:not(#status)');
    const details = document.querySelector('details.conversion-details');
    const summary = details?.querySelector('summary');
    const initiallyClosed = details ? !details.open : null;
    if (summary && initiallyClosed) summary.click();
    return {message: feedback?.innerText ?? '', isAlert: feedback?.getAttribute('role') === 'alert', download: window.__ilovepptDownloadName ?? null,
      summary:summary?.textContent?.trim() ?? '', initiallyClosed, expanded: details?.open ?? false, body:details?.innerText ?? '',
      rows: details ? [...details.querySelectorAll('tbody tr,ul li,ol li')].map(row => row.innerText) : [], enabled:!document.querySelector('#files')?.disabled};
  })()`);
  if (fixture.feedback === 'error') {
    const success = state.isAlert && !state.download && state.enabled && !state.summary;
    await writeFile(destination, JSON.stringify({...state, success}, null, 2));
    if (!success) throw Error(`Expected an all-unreadable alert with no export. ${state.message}`);
    return;
  }
  const positions = fixture.files.map(name => state.body.indexOf(name));
  const expectedOrder = positions.every((point, index) => point >= 0 && (!index || point > positions[index - 1]));
  const expectedStatuses = [/(?:slide\s*1|1\s*slide)/i, /skipped.*(?:open|read|decod)/i, /(?:slide\s*2|2\s*slide)/i];
  const statusText = state.rows.length === 3 ? state.rows : positions.map((start, index) => state.body.slice(start, positions[index + 1] || state.body.length));
  const success = !state.isAlert && Boolean(state.download) && /^Slide details/i.test(state.summary) && state.initiallyClosed && state.expanded &&
    expectedOrder && expectedStatuses.every((pattern, index) => pattern.test(statusText[index]?.replace(/\s+/g, ' ') ?? ''));
  await writeFile(destination, JSON.stringify({...state, statusText, expectedOrder, success}, null, 2));
  if (!success) throw Error('Missing expected expanded Slide details status or source order.');
}

async function completeZip(path) {
  try {
    const {size} = await stat(path);
    if (size < 22) return false;
    const file = await open(path);
    try {
      const end = Buffer.alloc(22);
      const {bytesRead} = await file.read(end, 0, end.length, size - end.length);
      // PPTX exports have a ZIP end-of-central-directory record and no ZIP comment.
      return bytesRead === end.length && end.readUInt32LE(0) === 0x06054b50;
    } finally { await file.close(); }
  } catch (error) {
    if (!['ENOENT', 'EBUSY', 'EPERM'].includes(error.code)) throw error;
    return false;
  }
}

async function copyObjectUrl(page) {
  const blob = await evaluate(page, `(() => {
    const data = window.__ilovepptDownloadData;
    if (!data) return null;
    window.__ilovepptDownloadData = null;
    return data;
  })()`);
  return blob ? Buffer.from(blob.slice(blob.indexOf(',') + 1), 'base64') : null;
}

const profile = await mkdtemp(join(tmpdir(), 'iloveppt-unseen-'));
const restrictions = auditNetwork ? ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--proxy-server=direct://'] : [];
const profileFlags = profileConversion ? ['--enable-precise-memory-info'] : [];
const browser = spawn(chrome, [
  '--headless=new', '--no-first-run', '--disable-background-networking', '--no-default-browser-check',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  ...restrictions, ...profileFlags, '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
], {stdio: 'ignore', windowsHide: true});
const browserExited = new Promise(done => {
  browser.once('exit', done);
  browser.once('error', done);
});
const exports = outputDir ? resolve(outputDir) : join(root, 'exports' + suite + (useOcr ? '-ocr' : ''));
await mkdir(exports, {recursive: true});

try {
  const debugEndpoint = await until(async () => {
    try {
      const port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim();
      return `http://127.0.0.1:${port}`;
    } catch { return null; }
  }, 15000, 'Chrome debugging');
  const {webSocketDebuggerUrl} = await (await fetch(`${debugEndpoint}/json/version`)).json();
  const browserCdp = connect(webSocketDebuggerUrl);
  const downloadDir = join(profile, 'downloads');
  await browserCdp.call('Browser.setDownloadBehavior', {behavior: 'allowAndName', downloadPath: downloadDir, eventsEnabled: true});
  const downloads = new Map();
  const downloadCounts = new Map();
  browserCdp.on('Browser.downloadWillBegin', ({guid, suggestedFilename}) => {
    downloads.set(suggestedFilename, guid);
    downloadCounts.set(suggestedFilename, 1 + (downloadCounts.get(suggestedFilename) ?? 0));
  });

  for (const fixture of fixtures) {
    const started = performance.now();
    const target = await browserCdp.call('Target.createTarget', {url});
    const targets = await (await fetch(`${debugEndpoint}/json/list`)).json();
    const page = connect(targets.find(({id}) => id === target.targetId).webSocketDebuggerUrl);
    const requests = new Map();
    try {
      if (auditNetwork) {
        const track = ({request}, sessionId) => {
          if (!request?.url.startsWith('http')) return;
          const entry = {method: request.method, url: request.url, scope: sessionId ? 'worker' : 'page'};
          requests.set(`${entry.scope} ${entry.method} ${entry.url}`, entry);
        };
        page.on('Network.requestWillBeSent', track);
        const attach = {autoAttach: true, waitForDebuggerOnStart: true, flatten: true};
        page.on('Target.attachedToTarget', async ({sessionId}) => {
          try { await page.call('Network.enable', {}, sessionId, 4500); }
          catch { /* Some internal Chrome targets expose no network domain. */ }
          await page.call('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
        });
        await page.call('Network.enable');
        await page.call('Target.setAutoAttach', attach);
        // Initial target creation may finish before Network is enabled.
        await page.call('Page.navigate', {url});
      }
      await until(() => evaluate(page, "Boolean(document.querySelector('input[type=file]#files') && document.querySelector('#download'))"), 15000, 'app controls');
      if (useOcr) await evaluate(page, "document.querySelector('[role=switch]').click()");
      const selectedFiles = fixture.files || [fixture.file];
      async function selectFiles() {
        const {root: documentNode} = await page.call('DOM.getDocument');
        const {nodeId} = await page.call('DOM.querySelector', {nodeId: documentNode.nodeId, selector: 'input[type=file]#files'});
        await page.call('DOM.setFileInputFiles', {nodeId, files: selectedFiles.map(file => resolve(root, file))});
        await until(() => evaluate(page, "!document.querySelector('#download').disabled"), 10000, 'enabled download button');
      }
      async function startConversion() {
        await evaluate(page, `(() => {
          performance.clearMeasures();
          window.__ilovepptDownloadName = window.__ilovepptDownloadData = null;
        })()`);
        await page.call('Runtime.evaluate', {expression: "document.querySelector('#download').click()", userGesture: true});
      }
      await selectFiles();
      // Confirm that the download originates from the browser action on this page.
      await evaluate(page, `(() => {
        const blobs = new Map();
        const create = URL.createObjectURL.bind(URL);
        URL.createObjectURL = payload => {
          const url = create(payload);
          if (payload instanceof Blob) blobs.set(url, payload);
          return url;
        };
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {
          const payload = blobs.get(this.href);
          if (this.download.endsWith('.pptx') && payload) {
            blobs.delete(this.href);
            window.__ilovepptDownloadName = this.download;
            // Retain the generated blob in case the desktop delays the disk transfer.
            const reader = new FileReader();
            reader.onload = () => { window.__ilovepptDownloadData = reader.result; };
            reader.readAsDataURL(payload);
          }
          return click.call(this);
        };
      })()`);
      let conversionStarted = performance.now();
      await startConversion();
      if (fixture.feedback === 'error') {
        await until(() => evaluate(page, "Boolean(document.querySelector('.feedback[role=alert]') && !document.querySelector('#status'))"),
          30000, 'all-unreadable image rejection');
        await assessFeedback(page, fixture, join(exports, `${fixture.id}-feedback.json`));
        console.log(`${fixture.id}: unreadable inputs rejected without a download`);
        continue;
      }
      const source = basename(fixture.file);
      const expectedName = `${source.slice(0, -extname(source).length)}-editable.pptx`;
      const priorDownloadCount = downloadCounts.get(expectedName) ?? 0;
      if (cancelSmoke) {
        const progress = await until(() => evaluate(page, String.raw`(() => {
          const cancel = [...document.querySelectorAll('button')].find(button => /^Cancel(?: conversion)?$/i.test(button.textContent.trim()));
          const status = document.querySelector('#status');
          const phase = ${JSON.stringify(cancelPhase || null)};
          const active = phase ? status?.dataset.phase === phase :
            status?.textContent?.match(/(?:Rebuilding|Recovering text on|Checking text on) (?:page|slide) \d+ of \d+/i);
          return Boolean(cancel && !cancel.disabled && active) && status.textContent;
        })()`), 45000, 'an enabled cancellation control during active reconstruction');
        const cancelledAt = performance.now();
        await page.call('Runtime.evaluate', {expression: `([...document.querySelectorAll('button')].find(button => /^Cancel(?: conversion)?$/i.test(button.textContent.trim()))).click()`, userGesture: true});
        await until(() => evaluate(page, `!document.querySelector('[aria-busy=true]') && !document.querySelector('#status')`),
          15000, 'the converter to return to idle after cancellation');
        const cancelLatencyMs = performance.now() - cancelledAt;
        if (!retryAfterCancel) await delay(1250);
        const state = await evaluate(page, `({feedback:document.querySelector('.feedback')?.textContent ?? '', download:window.__ilovepptDownloadName ?? null, controlsUsable:!document.querySelector('#files')?.disabled})`);
        const generated = requests.size && [...requests.values()].some(item => item.method !== 'GET' || new URL(item.url).origin !== new URL(url).origin);
        const smoke = {progress, cancelLatencyMs: Math.round(cancelLatencyMs), ...state, unexpectedNetwork: Boolean(generated), downloaded: (downloadCounts.get(expectedName) ?? 0) > priorDownloadCount};
        await writeFile(join(exports, `${fixture.id}-cancellation.json`), JSON.stringify(smoke, null, 2));
        if (smoke.download || smoke.downloaded || !smoke.controlsUsable || smoke.unexpectedNetwork || /PowerPoint is ready/i.test(smoke.feedback)) throw Error('Cancellation did not leave an idle converter without a download.');
        console.log(`${fixture.id} cancelled in ${smoke.cancelLatencyMs}ms; converter idle and no download`);
        if (!retryAfterCancel) continue;
        conversionStarted = performance.now();
        await startConversion();
      }
      const samples = [];
      for (let run = 0; run < repeat; run++) {
        if (run) {
          // Reuse the same document and workers for warm runs.
          downloads.delete(expectedName);
          await selectFiles();
          conversionStarted = performance.now();
          await startConversion();
        }
        let peakSampledJsHeapBytes = 0;
        const downloadedFile = await until(async () => {
          const feedback = await evaluate(page, "({alert:document.querySelector('.feedback[role=alert]')?.textContent,download:window.__ilovepptDownloadName,jsHeap:performance.memory?.usedJSHeapSize})");
          if (profileConversion) peakSampledJsHeapBytes = Math.max(peakSampledJsHeapBytes, feedback.jsHeap || 0);
          if (feedback.alert) throw Error(feedback.alert);
          if (feedback.download === expectedName) {
            const guid = downloads.get(expectedName);
            if (guid) {
              const expectedFile = join(downloadDir, guid);
              if (await completeZip(expectedFile)) return expectedFile;
              const inProgress = `${expectedFile}.crdownload`;
              if (await completeZip(inProgress)) return inProgress;
            }
            return copyObjectUrl(page);
          }
          return null;
        }, timeoutSeconds * 1000, `PPTX export for ${fixture.id}`);
        const destination = join(exports, fixture.id + (run ? `-warm-${run}` : '') + '.pptx');
        if (Buffer.isBuffer(downloadedFile)) await writeFile(destination, downloadedFile);
        else await copyFile(downloadedFile, destination);
        if (profileConversion) {
          const measures = await evaluate(page, `performance.getEntriesByType('measure')
            .filter(entry => entry.name.startsWith('ILovePPT:'))
            .map(entry => ({phase:entry.name.slice(9), ms:Math.round(entry.duration)}))`);
          if (!measures.length) throw Error('The conversion did not publish stage timings.');
          const stages = {};
          for (const {phase, ms} of measures) stages[phase] = (stages[phase] ?? 0) + ms;
          samples.push({
            run: run ? 'warm' : retryAfterCancel ? 'after-cancel' : 'cold',
            wallMs: Math.round(performance.now() - conversionStarted),
            stagesMs: stages, stages:measures,
            peakSampledJsHeapBytes: peakSampledJsHeapBytes || null
          });
        }
      }
      if (profileConversion) {
        const inputBytes = (await Promise.all(selectedFiles.map(file => stat(resolve(root, file))))).reduce((sum,file) => sum+file.size,0);
        const sorted = samples.map(sample => sample.wallMs).sort((a,b) => a-b);
        const percentile = value => sorted[Math.ceil(sorted.length*value)-1];
        const middle = Math.floor(sorted.length/2);
        const medianMs = sorted.length % 2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2;
        const timing = {inputBytes, medianMs, p95Ms:percentile(.95),
          memoryMetric:'Sampled page JavaScript heap, excluding native and worker memory', samples};
        await writeFile(join(exports, `${fixture.id}-timings.json`), JSON.stringify(timing,null,2));
        console.log(`${fixture.id} timings: ${samples.map(sample => sample.run + ' ' + sample.wallMs + 'ms').join(', ')}`);
      }
      if (retryAfterCancel && (downloadCounts.get(expectedName) ?? 0) > priorDownloadCount + repeat) {
        throw Error('An extra download appeared after cancellation and retry.');
      }
      if (fixture.feedback) {
        await until(() => evaluate(page, "Boolean(document.querySelector('details.conversion-details'))"), 5000, 'Slide details');
        await assessFeedback(page, fixture, join(exports, `${fixture.id}-feedback.json`));
      }
      if (auditNetwork) {
        const expected = new URL(url).origin;
        const observed = [...requests.values()];
        const unexpected = observed.filter(item => new URL(item.url).origin !== expected || item.method !== 'GET');
        const storage = await evaluate(page, `(async () => ({
          localItems:localStorage.length, sessionItems:sessionStorage.length,
          databases:(await indexedDB.databases()).length, cacheStores:(await caches.keys()).length
        }))()`);
        const unexpectedStorage = Object.values(storage).some(count => count !== 0);
        await writeFile(join(exports, `${fixture.id}-network.json`), JSON.stringify({expected, observed, unexpected, storage, unexpectedStorage}, null, 2));
        console.log(`${fixture.id} network: ${observed.length} distinct HTTP requests, ${unexpected.length} outside expected local GETs`);
        if (unexpected.length || unexpectedStorage) process.exitCode = 1;
      }
      console.log(`${fixture.id}: ${((performance.now() - started) / 1000).toFixed(2)}s`);
    } catch (error) {
      const detail = await evaluate(page, "document.querySelector('.feedback')?.textContent").catch(() => '');
      console.error(`${fixture.id}: ${error.message}${detail ? ` ${detail}` : ''}`);
      process.exitCode = 1;
    } finally {
      page.close();
      await browserCdp.call('Target.closeTarget', {targetId: target.targetId}, undefined, 2500).catch(() => {});
    }
  }
  // Chrome can exit without replying to this command. The owned child is the
  // authoritative cleanup boundary, so never wait for a CDP acknowledgement.
  void browserCdp.call('Browser.close', {}, undefined, 1000).catch(() => {});
  await delay(120);
  browserCdp.close();
} finally {
  await Promise.race([browserExited, delay(500)]);
  if (browser.exitCode === null) browser.kill();
  await Promise.race([browserExited, delay(700)]);
  browser.unref();
  // The only recursive removal is this run's unique mkdtemp directory.
  if (profile.startsWith(join(tmpdir(), 'iloveppt-unseen-'))) {
    await Promise.race([rm(profile, {recursive: true, force: true, maxRetries: 2, retryDelay: 200}), delay(1800)]).catch(() => {});
  }
}
// Undici's WebSocket may retain a closing socket after Chrome is gone. All
// fixture reports/downloads are fully written here, so do not let it pin CI.
setTimeout(() => process.exit(process.exitCode ?? 0), 250).unref();
