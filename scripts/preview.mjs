import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const prototypeRoot = fileURLToPath(new URL('../prototypes/', import.meta.url));
const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.md', 'text/plain; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
]);

export function createPreviewServer() {
  return createServer(async (request, response) => {
    const send = (status, body, type = 'text/plain; charset=utf-8') => {
      response.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(request.method === 'HEAD' ? undefined : body);
    };

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      send(405, 'Only GET and HEAD are available.');
      return;
    }

    let file;
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
      file = resolve(prototypeRoot, `.${pathname}`);
      const pathFromRoot = relative(prototypeRoot, file);
      if (pathFromRoot === '..' || pathFromRoot.startsWith(`..${sep}`) || isAbsolute(pathFromRoot)) {
        send(403, 'Prototype files only.');
        return;
      }
    } catch {
      send(400, 'Invalid path.');
      return;
    }

    try {
      if ((await stat(file)).isDirectory()) file = resolve(file, 'index.html');
      const body = await readFile(file);
      send(200, body, contentTypes.get(extname(file)) ?? 'application/octet-stream');
    } catch {
      send(404, 'Prototype not found.');
    }
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const port = Number(process.env.ZHIBAN_PREVIEW_PORT ?? 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('ZHIBAN_PREVIEW_PORT must be an integer from 1 to 65535.');
  }
  const server = createPreviewServer();
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE'
      ? `端口 ${port} 已被占用，请设置 ZHIBAN_PREVIEW_PORT 使用其他端口。`
      : error.message);
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`智办工作台原型：http://127.0.0.1:${port}/`);
    console.log('仅提供本地静态原型，不连接真实业务接口。按 Ctrl+C 停止。');
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
}
