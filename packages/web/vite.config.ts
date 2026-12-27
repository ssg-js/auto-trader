import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const API = process.env.API_URL ?? 'http://localhost:8787';
/** 앱 버전은 저장소 루트 package.json 한 곳에서만 관리 */
const VERSION = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

/**
 * 빌드할 때 /version.json { version, build } 을 만들고, 같은 build 값을 index.html 에도 넣는다.
 * 열려 있는 화면은 둘을 비교해 새 배포를 알아챈다 (src/local/update.ts).
 * build 는 결과 파일 이름(내용 해시)으로 만들어서, 문서만 고친 배포처럼 화면이 그대로면 바뀌지 않는다.
 */
const versionFile = (): Plugin => ({
  name: 'version-file',
  apply: 'build',
  enforce: 'post',
  generateBundle(_, bundle) {
    const names = Object.keys(bundle).filter((n) => n.startsWith('assets/')).sort();
    const build = createHash('sha256').update(names.join('\n')).digest('hex').slice(0, 12);
    const html = bundle['index.html'];
    if (html?.type !== 'asset') throw new Error('index.html 을 찾을 수 없습니다');
    html.source = String(html.source).replace('</head>', `  <meta name="app-build" content="${build}" />\n  </head>`);
    this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version: VERSION, build }) });
  },
});

export default defineConfig({
  plugins: [react(), versionFile()],
  define: { __APP_VERSION__: JSON.stringify(VERSION) },
  server: {
    host: true, // 같은 Wi-Fi 의 휴대폰에서 접속 가능
    proxy: {
      '/api': API,
      '/ws': { target: API.replace(/^http/, 'ws'), ws: true },
    },
  },
});
