const bearerTokensMasked = (text: string) => text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/g, "$1 •••");

const valuesNamedLikeSecretsMasked = (text: string) =>
  text.replace(/\b([A-Za-z0-9_]*(?:token|key|secret|password|passwd|auth)[A-Za-z0-9_]*)(\s*[=:]\s*)(?!(?:Bearer|Basic) )("[^"]*"|'[^']*'|[^\s&"']+)/gi, "$1$2•••");

const longRandomStringsMasked = (text: string) => text.replace(/[A-Za-z0-9_+=-]{24,}/g, (run) => (/[0-9]/.test(run) && /[A-Za-z]/.test(run) ? "•••" : run));

/** Hides what looks like a secret: values of variables named like keys or tokens, bearer tokens, and long random strings. */
export const masked = (text: string) => longRandomStringsMasked(valuesNamedLikeSecretsMasked(bearerTokensMasked(text)));

/**
 * Hides what looks like a secret in a page's code, where a name like `key:` is as often a property as a secret, so its
 * value stays: bearer tokens and long random strings, as keys are.
 */
export const maskedInCode = (text: string) => longRandomStringsMasked(bearerTokensMasked(text));
