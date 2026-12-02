/** Demo products. Idempotent: upserts by name. Run: npm run db:seed */
import '../src/config/load-env';
import { PrismaClient } from '@prisma/client';
import { loadConfig } from '../src/config/app.config';

const prisma = new PrismaClient({ datasourceUrl: loadConfig().databaseUrl });

const PRODUCTS = [
  { name: 'Water heater 50gal', priceCents: 89900, stock: 5 },
  { name: 'Smart thermostat', priceCents: 19900, stock: 25 },
  { name: 'Copper pipe 10ft', priceCents: 2450, stock: 200 },
  { name: 'Furnace filter (4-pack)', priceCents: 3900, stock: 3 }, // low stock: good for the stock-failed demo
];

async function main() {
  for (const p of PRODUCTS) {
    const existing = await prisma.product.findFirst({ where: { name: p.name } });
    if (existing) await prisma.product.update({ where: { id: existing.id }, data: { stock: p.stock, priceCents: p.priceCents } });
    else await prisma.product.create({ data: p });
  }
  const all = await prisma.product.findMany({ orderBy: { name: 'asc' } });
  console.table(all.map((p) => ({ id: p.id, name: p.name, price: `$${(p.priceCents / 100).toFixed(2)}`, stock: p.stock })));
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
