// Stamps the icon and version info onto the packaged Strata.exe.
// electron-builder normally does this, but its tool for it needs symlink rights on Windows,
// so it's turned off in package.json (signAndEditExecutable: false) and done here instead,
// with resedit (plain JavaScript, so it works the same on Windows and Linux).
//
// Usage: node scripts/set-exe-info.mjs [path\to\Strata.exe]

import * as ResEdit from 'resedit';
import * as PELibrary from 'pe-library';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const exe = path.resolve(process.argv[2] || path.join(root, 'dist', 'win-unpacked', 'Strata.exe'));
const ico = path.join(root, 'build', 'icon.ico');
if (!existsSync(exe)) {
  console.error('Not found: ' + exe);
  process.exit(1);
}

const exeData = PELibrary.NtExecutable.from(readFileSync(exe));
const res = PELibrary.NtExecutableResource.from(exeData);
const iconFile = ResEdit.Data.IconFile.from(readFileSync(ico));
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
const groupId = groups.length ? groups[0].id : 1, lang = groups.length ? groups[0].lang : 1033;
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, iconFile.icons.map((i) => i.data));

const [a, b, c] = pkg.version.split('.').map(Number);
const display = `${pkg.version} build ${pkg.buildStamp}`;
const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
vi.setFileVersion(a, b, c, 0, 1033);
vi.setProductVersion(a, b, c, 0, 1033);
vi.setStringValues({ lang: 1033, codepage: 1200 }, {
  ProductName: pkg.productName, FileDescription: pkg.productName, CompanyName: 'resrge',
  LegalCopyright: `Copyright © ${new Date().getFullYear()} resrge`,
  OriginalFilename: 'Strata.exe', InternalName: 'Strata', FileVersion: `${pkg.version}.0`, ProductVersion: display,
});
vi.outputToResourceEntries(res.entries);
res.outputResource(exeData);
writeFileSync(exe, Buffer.from(exeData.generate()));
console.log(`Set icon and version (${display}) on ${exe}`);
