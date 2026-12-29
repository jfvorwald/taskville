// The rehearsal talks to this computer alone, and never through a proxy: the engine's token and the
// rigs' keys travel in these requests. So neither the runner nor what it starts has a proxy
// variable, whatever this account has set.

const PROXY = /^((https?|all|no)_proxy|node_use_env_proxy)$/i;
const FLAG = /--use-env-proxy(=\S+)?/g;

/** Whether this process was started to use a proxy, or was told of one. */
export const proxied = (env: NodeJS.ProcessEnv, execArgv: readonly string[]): boolean =>
  Object.keys(env).some((name) => PROXY.test(name)) ||
  `${env.NODE_OPTIONS ?? ""} ${execArgv.join(" ")}`.includes("--use-env-proxy");

/** Takes every mention of a proxy out of `env`. */
export function dropProxy(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  for (const name of Object.keys(env)) if (PROXY.test(name)) delete env[name];
  if (env.NODE_OPTIONS !== undefined) env.NODE_OPTIONS = env.NODE_OPTIONS.replace(FLAG, "");
  return env;
}
