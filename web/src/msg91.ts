export type Msg91Widget = { widgetId: string; tokenAuth: string };
type Reply = { message?: string };
type Method = (arg: unknown, success: (data: Reply) => void, failure: (error: Reply) => void) => void;

declare global {
  interface Window {
    initSendOTP?: (configuration: object) => void;
    sendOtp?: Method;
    verifyOtp?: Method;
    retryOtp?: Method;
  }
}

const HOSTS = ['https://verify.msg91.com/otp-provider.js', 'https://verify.phone91.com/otp-provider.js'];
export const CAPTCHA_ID = 'msg91-captcha';
let loading: Promise<boolean> | undefined;

export function loadMsg91(widget: Msg91Widget) {
  loading ??= new Promise(resolve => {
    const attempt = (i: number) => {
      if (i === HOSTS.length) return resolve(false);
      const script = document.createElement('script');
      script.src = HOSTS[i];
      script.async = true;
      script.onload = () => {
        window.initSendOTP?.({ widgetId: widget.widgetId, tokenAuth: widget.tokenAuth, exposeMethods: true, captchaRenderId: CAPTCHA_ID, success: () => {}, failure: () => {} });
        resolve(true);
      };
      script.onerror = () => attempt(i + 1);
      document.head.appendChild(script);
    };
    attempt(0);
  });
  return loading;
}

export function msg91(method: 'sendOtp' | 'verifyOtp' | 'retryOtp', arg: unknown) {
  return new Promise<Reply>((resolve, reject) => {
    const fn = window[method];
    if (!fn) return reject(new Error('SMS login is still loading. Try again in a moment.'));
    fn(arg, resolve, error => reject(new Error(error?.message || 'Could not send the SMS code. Try again.')));
  });
}
