import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

const repoName = process.env.GITHUB_REPOSITORY?.split('/')[1];
const isUserSite = repoName?.endsWith('.github.io');
const base = repoName && !isUserSite ? `/${repoName}/` : '/';
const CF_MAX_BYTES = 25 * 1024 * 1024;

function ortAssetsPlugin() {
  const ortDist = path.resolve('node_modules/onnxruntime-web/dist');
  return {
    name: 'ort-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const clean = (req.url || '').split('?')[0];
        const prefix = `${base}ort/`;
        if (!clean.startsWith(prefix)) return next();
        const fileName = path.basename(clean.slice(prefix.length));
        const fullPath = path.join(ortDist, fileName);
        if (!fs.existsSync(fullPath)) return next();
        res.setHeader(
          'Content-Type',
          fileName.endsWith('.wasm') ? 'application/wasm' : 'application/javascript'
        );
        res.end(fs.readFileSync(fullPath));
      });
    },
    generateBundle() {
      if (!fs.existsSync(ortDist)) return;
      for (const file of fs.readdirSync(ortDist)) {
        const full = path.join(ortDist, file);
        if (/^ort-wasm.*\.(wasm|mjs)$/.test(file) && fs.statSync(full).size < CF_MAX_BYTES) {
          this.emitFile({
            type: 'asset',
            fileName: `ort/${file}`,
            source: fs.readFileSync(full),
          });
        }
      }
    },
    closeBundle() {
      const assetsDir = path.resolve('dist/assets');
      if (!fs.existsSync(assetsDir)) return;
      for (const file of fs.readdirSync(assetsDir)) {
        const full = path.join(assetsDir, file);
        if (file.endsWith('.wasm') && fs.statSync(full).size >= CF_MAX_BYTES) {
          fs.unlinkSync(full);
          console.log(`Removed >25 MiB asset from dist/assets: ${file}`);
        }
      }
    },
  };
}

function localImageModelMiddleware(req, res, next) {
  const modelDir = path.resolve('image_model');
  const clean = (req.url || '').split('?')[0];
  const prefix = `${base}image_model/`;
  if (!clean.startsWith(prefix)) return next();

  const relPath = clean.slice(prefix.length);
  const fullPath = path.resolve(modelDir, relPath);
  if (
    !fullPath.startsWith(modelDir + path.sep) ||
    !fs.existsSync(fullPath) ||
    fs.statSync(fullPath).isDirectory()
  ) {
    return next();
  }

  const stat = fs.statSync(fullPath);
  res.setHeader(
    'Content-Type',
    fullPath.endsWith('.json') ? 'application/json' : 'application/octet-stream'
  );
  res.setHeader('Content-Length', String(stat.size));
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(fullPath).pipe(res);
}

function localImageModelPlugin() {
  return {
    name: 'local-image-model',
    configureServer(server) {
      server.middlewares.use(localImageModelMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(localImageModelMiddleware);
    },
  };
}

const ortPkg = JSON.parse(fs.readFileSync(path.resolve("node_modules/onnxruntime-web/package.json"), "utf8"));

export default defineConfig({
  define: { __ORT_VERSION__: JSON.stringify(ortPkg.version) },
  base,
  worker: { format: 'es' },
  assetsInclude: ['**/*.onnx'],
  optimizeDeps: { exclude: ['onnxruntime-web', 'onnxruntime-web/wasm', 'onnxruntime-web/webgpu'] },
  plugins: [ortAssetsPlugin(), localImageModelPlugin()],
});
