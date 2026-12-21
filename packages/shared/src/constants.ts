export const OMNIBRIDGE_EXTENSION_ID = 'dklakjfijgonjagdnhkobjppoibeeifo';

export const OMNIBRIDGE_EXTENSION_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqbRIhzy0/AjES+fVXKPPY/IkBlQyyU5bO30LjB88c6dTDZW8CM47SoYScyJYHUJtlNT1Vua74JTAENpO4BOKVvb/Uc5sbwlo6qeZ4yolm2gcXXwuA2tWmd9cQcKEcfUmpyOc1K5nCcCXl0qig4C1qND6W6MAlamqOmnkPhlVQX82mQiyd+gKS8yb56BWnx4+ZiG2vc1qat4KqqnE+I9i5ZwHQI/L85yAWIBAdVZDjLAdY6ESPGgC3ikDV0bGlNXf2nbvuf6eaVkR0eyqECEencaWBZZaooE8LwoSFoYqyyQxBULOSuhxxEBgx5ESAluAdfNY+dYYJ2emf+uS67nw4wIDAQAB';

export const OMNIBRIDGE_NATIVE_HOST_NAME = 'com.omnibridge.host';

export const DEFAULT_DAEMON_HOST = '127.0.0.1';
export const DEFAULT_DAEMON_PORT = 18971;

export const DEFAULT_CDP_IDLE_DETACH_MS = 10_000;
export const MAX_ELEMENT_MANIFEST_COUNT = 60;

export const HIGH_RISK_DOMAIN_PATTERNS: RegExp[] = [
  /(^|\.)paypal\.com$/i,
  /(^|\.)stripe\.com$/i,
  /(^|\.)alipay\.com$/i,
  /(^|\.)wechatpay\.cn$/i,
  /(^|\.)bank/i,
  /checkout/i,
  /billing/i,
  /accounts\.google\.com$/i,
  /login\.live\.com$/i,
  /auth0\.com$/i,
];

export const RESTRICTED_BROWSER_SCHEMES = [
  'chrome:',
  'edge:',
  'about:',
  'chrome-extension:',
  'extension:',
  'devtools:',
  'view-source:',
];
