import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const types = { html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', wasm: 'application/wasm', woff2: 'font/woff2', gz: 'application/octet-stream' };
createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname.replace(/^\/ILovePPT(?=\/|$)/,'');
    const path = route === '/' || !route ? 'index.html' : route.slice(1);
    if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(path) || path.split('/').some(p => p === '..' || p === '.')) throw Error();
    const bytes = await readFile('./site-graphics/' + path);
    res.writeHead(200, { 'Content-Type': types[path.split('.').at(-1)] || 'text/plain' }).end(bytes);
  } catch {
    res.writeHead(404).end('File unavailable. Run npm run build first.');
  }
}).listen(Number(process.env.IMAGE_TO_PPT_PORT || 4173), '127.0.0.1', function () {
  console.log('ILovePPT is ready at http://127.0.0.1:' + this.address().port);
});
