import { loginAvailable, useSyncStatus } from '../local/sync';
import { GoogleButton } from './GoogleButton';
import { Help } from './Help';

/** 전략 화면: 로그인하지 않은 사람에게 로그인하면 무엇이 되는지 알려주고 바로 로그인 */
export function LoginInvite() {
  const status = useSyncStatus();
  if (!loginAvailable || status.state !== 'off') return null;
  return (
    <section className="card login-invite">
      <div>
        <h3>
          {status.message ? '다시 로그인해 주세요' : '로그인하면 전략을 계정에 저장할 수 있어요'} <Help topic="account" />
        </h3>
        <p className="muted small">
          {status.message
            ? '로그인이 만료됐습니다. 이 기기의 전략은 그대로 있고, 다시 로그인하면 이어서 자동으로 맞춰집니다.'
            : 'PC와 휴대폰에서 같은 전략을 이어서 쓸 수 있습니다. 로그인하지 않아도 전략 만들기와 백테스트는 모두 되지만, 전략이 이 브라우저에만 남아서 브라우저 데이터를 지우면 사라집니다.'}
        </p>
      </div>
      <GoogleButton to="strategies" />
    </section>
  );
}
