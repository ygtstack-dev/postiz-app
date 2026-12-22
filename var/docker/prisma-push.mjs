// Brings the database to the schema of this image before the apps start. A
// database that only has more than the schema (the image was rolled back)
// starts as it is: its extra tables and columns stay for the next upgrade.
import { spawnSync } from 'child_process';

const prisma = './node_modules/.bin/prisma';
const schema =
  './libraries/nestjs-libraries/src/database/prisma/schema.prisma';

// without a terminal it refuses to drop something, with one it would ask
const push = spawnSync(
  prisma,
  ['db', 'push', '--skip-generate', '--schema', schema],
  { stdio: ['ignore', 'inherit', 'inherit'] }
);
if (push.status === 0) {
  process.exit(0);
}

const diff = spawnSync(
  prisma,
  [
    'migrate',
    'diff',
    '--from-schema-datasource',
    schema,
    '--to-schema-datamodel',
    schema,
    '--script',
  ],
  { encoding: 'utf8' }
);
const changes = (diff.stdout || '')
  .replace(/^--.*$/gm, '')
  .split(';')
  .map((change) => change.trim().replace(/\s+/g, ' '))
  .filter(Boolean);
const needed = changes.filter(
  (change) =>
    !/^DROP (TABLE|INDEX|TYPE) "[^"]+"$/.test(change) &&
    !/^ALTER TABLE "[^"]+" DROP (COLUMN|CONSTRAINT) "[^"]+"(, DROP (COLUMN|CONSTRAINT) "[^"]+")*$/.test(
      change
    )
);

if (diff.status !== 0 || !changes.length || needed.length) {
  console.error(
    'The database could not be brought to the schema of this version, nothing was changed.'
  );
  needed.forEach((change) => console.error(`  needed: ${change}`));
  process.exit(1);
}

console.warn(
  'The database is newer than this version. It is used as it is, nothing was removed:'
);
changes.forEach((change) => console.warn(`  kept: ${change}`));
