import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { UnifiedDiagnostic } from '@shadow/protocol';
import type { DiagnosticsStore } from '../diagnostics/store.js';

export interface OxfmtRunResult {
  ok: boolean;
  write: boolean;
  filesChecked: number;
  unformattedFiles: string[];
  durationMs: number;
  output: string;
  error?: string;
}

function resolveOxfmtInvocation(projectRoot: string): { cmd: string; prefixArgs: string[] } {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const scriptCandidates = [
    path.join(projectRoot, 'node_modules', 'oxfmt', 'bin', 'oxfmt'),
    path.resolve(moduleDir, '../../node_modules/oxfmt/bin/oxfmt'),
    path.resolve(moduleDir, '../../../../node_modules/oxfmt/bin/oxfmt'),
  ];
  for (const script of scriptCandidates) {
    if (fs.existsSync(script)) {
      return { cmd: process.execPath, prefixArgs: [script] };
    }
  }
  const binName = process.platform === 'win32' ? 'oxfmt.cmd' : 'oxfmt';
  return { cmd: binName, prefixArgs: [] };
}

/**
 * Run oxfmt in check (`--list-different`) or write (`--write`) mode on target files or project root.
 */
export async function runOxfmt(
  projectRoot: string,
  files: string[] = [],
  options: { write?: boolean; store?: DiagnosticsStore } = {},
): Promise<OxfmtRunResult> {
  const startedAt = Date.now();
  const write = options.write ?? true;
  const resolved = resolveOxfmtInvocation(projectRoot);
  const targets = files.length > 0 ? files : ['.'];
  const args = [
    ...resolved.prefixArgs,
    write ? '--write' : '--list-different',
    '--no-error-on-unmatched-pattern',
    ...targets,
  ];

  return new Promise((resolve) => {
    execFile(
      resolved.cmd,
      args,
      {
        cwd: projectRoot,
        shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolved.cmd),
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        const durationMs = Date.now() - startedAt;
        const combined = `${stdout ?? ''}\n${stderr ?? ''}`.trim();
        const unformattedFiles = !write
          ? (stdout ?? '')
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean)
          : [];

        if (options.store) {
          if (write && !err) {
            if (files.length === 0) {
              options.store.clearSource('oxfmt');
            } else {
              options.store.replaceFilesForSource('oxfmt', files, []);
            }
          } else if (!write) {
            const diags: UnifiedDiagnostic[] = unformattedFiles.map((file) => ({
              id: `oxfmt:${file}`,
              source: 'oxfmt',
              severity: 'warning',
              file,
              line: 1,
              column: 1,
              message: 'File is not formatted according to oxfmt',
              code: 'oxfmt/format',
            }));
            options.store.replaceSourceDiagnostics('oxfmt', diags);
          }
        }

        // oxfmt --list-different exits with code 1 when unformatted files are found (normal check outcome)
        const exitCode = err ? (err as unknown as { code?: number | string }).code : undefined;
        const isCheckDiffExit = !write && exitCode === 1 && unformattedFiles.length > 0;
        if (err && !isCheckDiffExit) {
          resolve({
            ok: false,
            write,
            filesChecked: targets.length,
            unformattedFiles,
            durationMs,
            output: combined,
            error: err.message,
          });
          return;
        }

        resolve({
          ok: write ? true : unformattedFiles.length === 0,
          write,
          filesChecked: targets.length,
          unformattedFiles,
          durationMs,
          output: combined || (write ? `Formatted ${targets.length} target(s) in ${durationMs}ms` : 'All files formatted'),
        });
      },
    );
  });
}
