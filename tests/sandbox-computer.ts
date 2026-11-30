/** Sandboxes run on Macs and on Linux alone, so what sets up their VMs is tested there, with what it runs of Unix here (sh, du, pipes): it names this computer's paths in a VM, which Windows' have no place in. */
export const RUNS_SANDBOXES = process.platform !== "win32";
