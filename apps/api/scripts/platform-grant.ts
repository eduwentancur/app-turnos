/**
 * Da (o quita) permisos de superadmin de Turnito a un usuario existente.
 *   pnpm --filter api platform:grant email@dominio.com
 *   pnpm --filter api platform:grant email@dominio.com --revoke
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

const [email, flag] = process.argv.slice(2);
if (!email) {
  console.error('Uso: pnpm --filter api platform:grant email@dominio.com [--revoke]');
  process.exit(1);
}
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
const revoke = flag === '--revoke';
try {
  const user = await prisma.user.update({ where: { email: email.trim().toLowerCase() }, data: { isPlatformAdmin: !revoke } });
  console.log(`[OK] ${user.email} ${revoke ? 'ya no es' : 'ahora es'} superadmin de Turnito`);
} catch {
  console.error(`[ERROR] No existe un usuario con el email ${email}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
