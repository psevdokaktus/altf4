// Run locally with the participant names as arguments; never commit its output.
import { randomBytes, createHash } from 'node:crypto';

const members = process.argv.slice(2);
if (!members.length || members.some(name => !/^[a-zA-Z0-9_]{1,32}$/.test(name)) || new Set(members).size !== members.length) {
  console.error('Укажи уникальные ники из members.js: node profile-worker/issue-codes.mjs psevdokaktus ToneSpire');
  process.exitCode = 1;
} else {
  const hashes = {}, codes = {};
  for (const name of members) {
    const code = randomBytes(32).toString('base64url');
    codes[name] = code;
    hashes[createHash('sha256').update(code).digest('hex')] = name;
  }
  console.log('Личные коды — передай каждому только его код и не загружай этот вывод в GitHub:');
  for (const [member, code] of Object.entries(codes)) console.log(member + ': ' + code);
  console.log('\nЗначение секрета PROFILE_CODES (вставить одной строкой в Cloudflare, НЕ в репозиторий):');
  console.log(JSON.stringify(hashes));
}
