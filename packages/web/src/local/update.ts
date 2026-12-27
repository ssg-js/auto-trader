import { useEffect, useState } from 'react';

/**
 * 새 배포 알아채기: 지금 화면의 build 값(index.html 에 적힌 것)과 서버의 /version.json 을 비교한다.
 * 앱으로 돌아올 때와 켜 둔 동안 5분마다 확인. 다르면 안내만 하고, 새로고침은 사용자가 직접 누른다.
 */
declare const __APP_VERSION__: string;
export const APP_VERSION = __APP_VERSION__;

const CHECK_MS = 5 * 60_000;
const myBuild = document.querySelector<HTMLMetaElement>('meta[name="app-build"]')?.content;

export interface NewVersion {
  version: string;
  build: string;
}

async function fetchNewVersion(): Promise<NewVersion | undefined> {
  if (!myBuild) return undefined; // 개발 서버에는 build 값이 없음
  try {
    const res = await fetch('/version.json', { cache: 'no-store' });
    const v = (await res.json()) as Partial<NewVersion>;
    return res.ok && v.build && v.version && v.build !== myBuild ? { version: v.version, build: v.build } : undefined;
  } catch {
    return undefined; // 오프라인이면 다음에 다시 확인
  }
}

export function useNewVersion() {
  const [found, setFound] = useState<NewVersion>();
  useEffect(() => {
    let alive = true;
    const check = async () => {
      if (document.visibilityState !== 'visible') return;
      const v = await fetchNewVersion();
      if (alive && v) setFound((cur) => (cur?.build === v.build ? cur : v));
    };
    check();
    const timer = setInterval(check, CHECK_MS);
    document.addEventListener('visibilitychange', check);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return found;
}

/** 저장하지 않은 내용이 있는지 (전략 편집 화면이 알려줌) — 새로고침 전에 한 번 더 물어보기 위해 */
export const unsaved = { current: false };
