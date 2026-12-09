import fs from 'node:fs';
import path from 'node:path';

function pythonUsesSqlalchemy(dir, file) {
  try {
    const target = path.join(dir, file);
    return fs.statSync(target).size <= 256 * 1024
      && /(?:^|[\s"'[,])sqlalchemy(?:[\s"'[\],<=>!~;@]|$)/im.test(fs.readFileSync(target, 'utf8'));
  } catch {
    return false;
  }
}

export function detectDbhubStacks(stacks, dir, files, dependencies) {
  if (dependencies?.prisma || dependencies?.['@prisma/client'] || files.has('schema.prisma')) stacks.add('prisma');
  if (dependencies?.['drizzle-orm'] || dependencies?.['drizzle-kit']) stacks.add('drizzle');
  if (dependencies?.typeorm) stacks.add('typeorm');
  for (const file of files) {
    if (/\.(?:sqlite3?|db)$/i.test(file)) stacks.add('sqlite');
    if (/^(?:drizzle|typeorm)\.config\.[cm]?[jt]s$/i.test(file)) stacks.add(file.split('.')[0].toLowerCase());
    if (/^(?:dbhub\.toml|(?:ormconfig|knexfile|database|db\.config)\.(?:json|toml|ya?ml|[cm]?[jt]s))$/i.test(file)) {
      stacks.add('database-config');
    }
    if (!stacks.has('sqlalchemy') && /^(?:pyproject\.toml|Pipfile|requirements(?:[-.][\w-]+)?\.txt)$/i.test(file)
      && pythonUsesSqlalchemy(dir, file)) stacks.add('sqlalchemy');
  }
}
