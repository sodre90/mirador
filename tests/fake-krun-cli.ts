import type { ContainerRun, ContainerRunOptions } from "../host/sandbox/container-cli.ts";
import { START_REQUEST_VARIABLE, STARTER_READY_LINE, type StartRequest } from "../host/sandbox/in-vm/start-frames.ts";
import { STARTER_PORT } from "../host/sandbox/krun.ts";
import { done, failed, FakePodmanCli } from "./fake-podman-cli.ts";
import { runHere } from "./in-vm-here.ts";

const valueAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1]!;
const labelsOf = (args: string[]) => Object.fromEntries(args.flatMap((arg, index) => (args[index - 1] === "--label" ? [arg.split("=") as [string, string]] : [])));

/** Rootless `podman` with krun, as far as its sandboxes use it: pods holding a relay container and a VM, all in memory; `exec` reaches no VM. */
export class FakeKrunCli extends FakePodmanCli {
  /** Each pod's labels, and the containers it holds. */
  readonly pods = new Map<string, { labels: Record<string, string>; containers: Set<string> }>();
  /** What a container's first process says before it ends, by the container's name, where it ends at once and is removed. */
  endsAtStartWhere: (name: string) => string | null = () => null;
  /** The variables of an image's config, by its name. */
  readonly imageEnvironments = new Map<string, string[]>();
  /** The requests the connectors carried to the VMs' starters, each with what it read. */
  readonly requests: { request: StartRequest; input: string }[] = [];

  protected override async answer(args: string[], options: ContainerRunOptions): Promise<ContainerRun> {
    const [command, sub] = args;
    if (command === "pod") return this.pod(sub!, args.slice(2));
    if (command === "image" && sub === "inspect" && this.imageEnvironments.has(args.at(-1)!)) return done(JSON.stringify([{ Config: { Env: this.imageEnvironments.get(args.at(-1)!) } }]));
    return super.answer(args, options);
  }

  private pod(sub: string, args: string[]) {
    if (sub === "create") {
      const name = valueAfter(args, "--name");
      if (this.pods.has(name)) return failed(`Error: adding pod to state: name "${name}" is in use: pod already exists`);
      this.pods.set(name, { labels: labelsOf(args), containers: new Set() });
      return done(name);
    }
    if (sub === "rm") {
      args.filter((arg, index) => !arg.startsWith("-") && args[index - 1] !== "--time").forEach((name) => this.removePod(name));
      return done();
    }
    if (sub === "exists") return this.pods.has(args[0]!) ? done() : failed("", 1);
    if (sub === "ps") return done(JSON.stringify([...this.pods].map(([Name, { labels }]) => ({ Name, Labels: labels }))));
    return failed(`unknown pod command ${sub}`);
  }

  private removePod(name: string) {
    if (this.staying.has(name)) return;
    this.pods.get(name)?.containers.forEach((container) => this.containers.delete(container));
    this.pods.delete(name);
  }

  protected override start(args: string[]) {
    const pod = valueAfter(args, "--pod");
    if (!this.pods.has(pod)) return failed(`Error: no pod with name or ID ${pod} found: no such pod`);
    const name = valueAfter(args, "--name");
    const started = super.start(args);
    this.pods.get(pod)!.containers.add(name);
    const lastSaid = this.endsAtStartWhere(name);
    if (lastSaid !== null) this.ending.set(name, lastSaid);
    return started;
  }

  /** A relay says it is ready, and a VM's starter that it listens. */
  protected override logs(name: string) {
    const vmListening = !name.endsWith("-relay") && this.containers.has(name) && !this.ending.has(name);
    return vmListening ? done(`${STARTER_READY_LINE} ${STARTER_PORT}\n`) : super.logs(name);
  }

  /** The connector in a relay container, its request run on this computer as the VM's starter would run it; krun's handler runs no `exec` in a VM. */
  protected override async exec(args: string[], options: ContainerRunOptions) {
    const inVm = args.find((arg) => this.containers.has(arg) && !arg.endsWith("-relay"));
    if (inVm !== undefined) return failed("Error: crun: the handler does not support exec: OCI runtime error");
    const requestJson = options.environment?.[START_REQUEST_VARIABLE];
    if (requestJson === undefined) return super.exec(args, options);
    const request = JSON.parse(requestJson) as StartRequest;
    this.requests.push({ request, input: options.input ?? "" });
    return runHere(request.command, options.input ?? "");
  }
}
