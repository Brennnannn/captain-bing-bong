'use strict';
// Test the built installer in Windows Sandbox: npm run sandbox-test
// Needs `npm run dist` first, and Windows Sandbox turned on (Windows 10/11
// Pro: "Turn Windows features on or off" -> Windows Sandbox, then reboot).
// Results land in dist/sandbox-results/summary.txt (watch it fill in).

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const results = path.join(dist, 'sandbox-results');
const sandboxExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsSandbox.exe');

if (!fs.existsSync(sandboxExe)) {
  console.error('Windows Sandbox is not turned on. In an admin PowerShell run:');
  console.error('  Enable-WindowsOptionalFeature -Online -FeatureName Containers-DisposableClientVM -All');
  console.error('then reboot.');
  process.exit(1);
}
if (!fs.readdirSync(dist).some((f) => /^Captain-Bing-Bong-Setup-.*\.exe$/.test(f))) {
  console.error('No installer in dist/. Run `npm run dist` first.');
  process.exit(1);
}

fs.rmSync(results, { recursive: true, force: true });
fs.mkdirSync(results, { recursive: true });

const folder = (host, inside, readOnly) =>
  `    <MappedFolder><HostFolder>${host}</HostFolder><SandboxFolder>${inside}</SandboxFolder><ReadOnly>${readOnly}</ReadOnly></MappedFolder>`;
const wsb = `<Configuration>
  <AudioInput>Enable</AudioInput>
  <MappedFolders>
${folder(dist, 'C:\\cbb\\dist', true)}
${folder(path.join(__dirname, 'sandbox'), 'C:\\cbb\\scripts', true)}
${folder(results, 'C:\\cbb\\results', false)}
  </MappedFolders>
  <LogonCommand>
    <Command>powershell -ExecutionPolicy Bypass -File C:\\cbb\\scripts\\test.ps1</Command>
  </LogonCommand>
</Configuration>
`;
const wsbFile = path.join(dist, 'sandbox.wsb');
fs.writeFileSync(wsbFile, wsb);
spawn(sandboxExe, [wsbFile], { detached: true, stdio: 'ignore' }).unref();
console.log('Windows Sandbox is starting. Progress: dist/sandbox-results/summary.txt (ends with DONE).');
