import type { ExecuteResult, Executor } from '@cloudflare/codemode'
import { NodeVM, type NodeVMOptions } from 'vm2'

/**
 * Options for {@link NodeVMExecutor}.
 */
export interface NodeVMExecutorOptions {
  /**
   * Environment variables injected into the sandbox as `process.env.*`.
   *
   * @example
   * ```ts
   * env: {
   *   GOOGLE_PLACES_API_KEY: process.env.GOOGLE_PLACES_API_KEY ?? '',
   * }
   * ```
   */
  env?: Record<string, string>

  /**
   * TypeScript compiler to use inside the vm2 sandbox.
   *
   * - `'typescript'` — uses the `typescript` package (default, must be installed)
   * - `'coffeescript'` — uses the `coffeescript` package
   * - `'javascript'` — no compilation, raw JS only
   *
   * @default 'typescript'
   */
  compiler?: NodeVMOptions['compiler']

  /**
   * Allow or deny `eval()` inside the sandbox.
   *
   * @default false
   */
  allowEval?: boolean

  /**
   * Allow or deny WebAssembly inside the sandbox.
   *
   * @default false
   */
  allowWasm?: boolean

  /**
   * Emit the raw code to stdout before running it.
   * Useful for debugging LLM-generated snippets.
   *
   * @default true
   */
  logCode?: boolean
}

/**
 * NodeVMExecutor — runs LLM-generated TypeScript code in an isolated vm2 sandbox.
 *
 * Implements the `Executor` interface from `@cloudflare/codemode` so it can be
 * passed directly to `createCodeTool`.
 *
 * The sandbox exposes provided tool functions via the `codemode` global,
 * matching the contract expected by `@cloudflare/codemode`'s `createCodeTool`.
 *
 * Errors are caught and returned as `ExecuteResult.error` — this executor never throws.
 *
 * @example
 * ```ts
 * import { NodeVMExecutor } from '@bthn/codemode-local-executor'
 *
 * const executor = new NodeVMExecutor({
 *   env: {
 *     GOOGLE_PLACES_API_KEY: process.env.GOOGLE_PLACES_API_KEY ?? '',
 *   },
 * })
 *
 * const result = await executor.execute(
 *   `async () => { return await codemode.searchMenu({ query: 'pizza' }) }`,
 *   { searchMenu: async ({ query }) => ({ items: [] }) }
 * )
 * ```
 */
export class NodeVMExecutor implements Executor {
  private readonly options: Required<NodeVMExecutorOptions>

  constructor(options: NodeVMExecutorOptions = {}) {
    this.options = {
      env: options.env ?? {},
      compiler: options.compiler ?? 'typescript',
      allowEval: options.allowEval ?? false,
      allowWasm: options.allowWasm ?? false,
      logCode: options.logCode ?? true,
    }
  }

  /**
   * Execute LLM-generated TypeScript code inside a vm2 sandbox.
   *
   * @param code  - An async function expression such as `async () => { ... }`
   * @param fns   - Tool functions exposed as `codemode.*` inside the sandbox
   * @returns     ExecuteResult with the return value or an error message
   */
  async execute(
    code: string,
    fns: Record<string, (...args: unknown[]) => Promise<unknown>>
  ): Promise<ExecuteResult> {
    const logs: string[] = []

    if (this.options.logCode) {
      console.log(`[NodeVMExecutor] executing code:\n${code}\n`)
    }

    const vm = new NodeVM({
      compiler: this.options.compiler,
      sandbox: {
        codemode: fns,
      },
      console: 'redirect',
      eval: this.options.allowEval,
      wasm: this.options.allowWasm,
      env: this.options.env,
    })

    vm.on('console.log', (...args: unknown[]) => {
      logs.push(args.map((a) => String(a)).join(' '))
    })
    vm.on('console.error', (...args: unknown[]) => {
      logs.push('[error] ' + args.map((a) => String(a)).join(' '))
    })
    vm.on('console.warn', (...args: unknown[]) => {
      logs.push('[warn] ' + args.map((a) => String(a)).join(' '))
    })
    vm.on('console.info', (...args: unknown[]) => {
      logs.push('[info] ' + args.map((a) => String(a)).join(' '))
    })

    try {
      // Wrap the code so it is immediately invoked inside a CommonJS module.
      // vm2 resolves the module.exports promise before returning.
      const wrappedCode = `
        module.exports = (async () => {
          const fn = ${code};
          return await fn(codemode);
        })();
      `

      const resultPromise = vm.run(wrappedCode, 'ai-generated.ts') as Promise<unknown>
      const result = await resultPromise

      return { result, logs }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { result: undefined, error: message, logs }
    }
  }
}
