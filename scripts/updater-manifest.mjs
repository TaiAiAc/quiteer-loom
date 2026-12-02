// Build one feed after every platform has uploaded its installer to the same draft release.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function collectInstallers(names) {
  const formats = {
    'darwin-aarch64-app': /(?:_|-)aarch64\.app\.tar\.gz$/i,
    'darwin-x86_64-app': /(?:_|-)(?:x64|x86_64)\.app\.tar\.gz$/i,
    'windows-x86_64-msi': /(?:_|-)(?:x64|x86_64)(?:_[\w-]+)?\.msi$/i,
    'windows-x86_64-nsis': /(?:_|-)(?:x64|x86_64)-setup\.exe$/i,
    'linux-x86_64-appimage': /(?:_|-)(?:amd64|x86_64)\.AppImage$/i,
    'linux-x86_64-deb': /(?:_|-)amd64\.deb$/i,
    'linux-x86_64-rpm': /\.x86_64\.rpm$/i,
  };
  return Object.fromEntries(Object.entries(formats).map(([target, pattern]) => {
    const matches = names.filter(n => pattern.test(n));
    if (matches.length !== 1) throw new Error(target + ' requires exactly one installer, found ' + matches.join(', '));
    return [target, matches[0]];
  }));
}

export function writeFeed(directory, version, repository, notes) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Expected a stable release version');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid repository');
  const cli = fileURLToPath(new URL('../node_modules/@tauri-apps/cli/tauri.js', import.meta.url));
  const platforms = {};
  const pub = Buffer.from(process.env.LOOM_UPDATER_PUBLIC_KEY || '', 'base64').toString().trim().split(/\r?\n/);
  const publicPacket = Buffer.from(pub[1] || '', 'base64');
  if (publicPacket.length !== 42) throw new Error('Invalid updater public key');
  for (const [target, name] of Object.entries(collectInstallers(fs.readdirSync(directory)))) {
    const file = path.join(directory, name);
    execFileSync(process.execPath, [cli, 'signer', 'sign', '--app-version', version, file], { stdio: ['ignore','ignore','inherit'] });
    const signature = fs.readFileSync(file + '.sig', 'utf8').trim();
    const packet = Buffer.from(Buffer.from(signature, 'base64').toString().split(/\r?\n/)[1] || '', 'base64');
    if (packet.length !== 74 || !packet.subarray(2,10).equals(publicPacket.subarray(2,10))) throw new Error('Signing key does not match the embedded public key');
    platforms[target] = { url: 'https://github.com/' + repository + '/releases/download/v' + version + '/' + encodeURIComponent(name), signature };
  }
  fs.writeFileSync(path.join(directory,'latest.json'), JSON.stringify({ version, notes, pub_date: new Date().toISOString(), platforms }, null, 2) + '\n');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [directory, tag, repository, notesFile] = process.argv.slice(2);
  writeFeed(directory, tag.replace(/^v/, ''), repository, fs.readFileSync(notesFile,'utf8').trim());
}
