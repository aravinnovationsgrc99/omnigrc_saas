/**
 * Creates the first organization and ADMIN user for a self-hosted pod.
 * Requires ADMIN_EMAIL and ADMIN_PASSWORD from environment.
 * Refuses passwords < 14 characters or equal to any default demo password.
 * Never prints ADMIN_PASSWORD.
 */
import { PrismaClient } from '@prisma/client';
import { Role, ProductAccessStatus } from '@omnigrc/shared';
import * as bcrypt from 'bcrypt';

const DEFAULT_PASSWORDS = new Set(['Admin@123456']);

async function main() {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  const orgName = (process.env.ORG_NAME || 'Primary Organization').trim();
  const adminName = (process.env.ADMIN_NAME || 'Platform Administrator').trim();

  if (!email || !email.includes('@')) {
    console.error('REFUSED: ADMIN_EMAIL environment variable is required and must be a valid email.');
    process.exit(1);
  }
  if (!password || password.length < 14) {
    console.error('REFUSED: ADMIN_PASSWORD must be at least 14 characters.');
    process.exit(1);
  }
  if (DEFAULT_PASSWORDS.has(password)) {
    console.error('REFUSED: ADMIN_PASSWORD cannot equal a default demo password.');
    process.exit(1);
  }

  const prisma = new PrismaClient();
  try {
    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      console.log(`Admin user "${email}" already exists (organizationId=${existingUser.organizationId}).`);
      return;
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const org = await prisma.organization.create({
      data: {
        name: orgName,
        primaryRegion: process.env.PRIMARY_REGION || 'UAE',
      },
    });

    const user = await prisma.user.create({
      data: {
        email,
        name: adminName,
        passwordHash,
        role: Role.ADMIN,
        organizationId: org.id,
      },
    });

    await prisma.organizationMembership.create({
      data: {
        organizationId: org.id,
        userId: user.id,
        role: Role.ADMIN,
        status: ProductAccessStatus.ACTIVE,
      },
    });

    console.log(
      JSON.stringify({
        created: true,
        organizationId: org.id,
        organizationName: org.name,
        adminUserId: user.id,
        adminEmail: user.email,
      }),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('create-first-admin failed:', err?.message || err);
  process.exit(1);
});
