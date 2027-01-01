import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    invitation: { findUnique: vi.fn(), update: vi.fn() },
    communityMember: { upsert: vi.fn(), update: vi.fn(), findFirst: vi.fn() },
    apiKey: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    user: { findUniqueOrThrow: vi.fn() },
    $transaction: vi.fn(),
  },
  getMembership: vi.fn(),
  requirePermission: vi.fn(),
}));

vi.mock("@/src/lib/db", () => ({ prisma: mocks.prisma }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), unstable_rethrow: vi.fn() }));
vi.mock("@/src/lib/auth/session", () => ({ requireUser: async () => ({ id: "user", email: "ana@example.com" }) }));
vi.mock("@/src/lib/auth/guards", () => ({
  getMembership: mocks.getMembership,
  requirePermission: mocks.requirePermission,
  requireCommunity: vi.fn(),
}));
vi.mock("@/src/lib/auth/password", () => ({ verifyPassword: async () => true }));
vi.mock("@/src/lib/community", () => ({ audit: vi.fn(), provisionCommunity: vi.fn() }));
vi.mock("@/src/lib/meta/capi", () => ({ communityTarget: vi.fn(), track: vi.fn() }));
vi.mock("@/src/lib/payments/whop", () => ({
  checkoutUrl: vi.fn(),
  connectedAccount: async () => null,
  stopRenewals: vi.fn(),
}));
vi.mock("@/src/lib/rate-limit", () => ({ rateLimit: vi.fn() }));

import { transferCommunity } from "./admin-members";
import { acceptInvitation } from "./community";
import { apiRoute } from "@/src/lib/api/http";
import { API_KEY_PREFIX } from "@/src/lib/api/http-constants";

const { prisma } = mocks;

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  prisma.$transaction.mockImplementation(async (work) => (typeof work === "function" ? work(prisma) : Promise.all(work)));
});

describe("aceptar una invitación", () => {
  const accept = () => acceptInvitation(null, form({ token: "token-de-prueba" }));
  const invite = (role: string) =>
    prisma.invitation.findUnique.mockResolvedValue({
      id: "inv",
      communityId: "c1",
      email: "ana@example.com",
      role,
      acceptedAt: null,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      community: { slug: "demo", deletedAt: null },
    });

  it("no reactiva a una persona suspendida", async () => {
    invite("MEMBER");
    mocks.getMembership.mockResolvedValue({ status: "SUSPENDED", role: "MEMBER" });
    expect((await accept())?.error).toContain("suspendido");
    expect(prisma.communityMember.upsert).not.toHaveBeenCalled();
    expect(prisma.invitation.update).not.toHaveBeenCalled();
  });

  it("no le quita la propiedad al dueño", async () => {
    invite("MEMBER");
    mocks.getMembership.mockResolvedValue({ status: "ACTIVE", role: "OWNER" });
    await accept();
    expect(prisma.communityMember.upsert.mock.calls[0][0].update).toEqual({});
  });

  it.each([
    ["sube de rol a un miembro activo", "INSTRUCTOR", { status: "ACTIVE", role: "MEMBER" }],
    ["readmite con el rol invitado a quien había salido", "MEMBER", { status: "LEFT", role: "ADMIN" }],
    ["admite a quien esperaba aprobación", "MEMBER", { status: "PENDING", role: "MEMBER" }],
  ])("%s", async (_, role, existing) => {
    invite(role);
    mocks.getMembership.mockResolvedValue(existing);
    await accept();
    expect(prisma.communityMember.upsert.mock.calls[0][0].update).toEqual({ role, status: "ACTIVE" });
  });
});

describe("claves de API", () => {
  it("se revocan al transferir la comunidad", async () => {
    mocks.requirePermission.mockResolvedValue({
      community: { id: "c1", slug: "demo" },
      member: { id: "dueno", role: "OWNER" },
      user: { id: "user" },
    });
    prisma.user.findUniqueOrThrow.mockResolvedValue({ passwordHash: "x" });
    prisma.communityMember.findFirst.mockResolvedValue({ id: "nuevo", status: "ACTIVE", role: "ADMIN" });
    await transferCommunity(null, form({ slug: "demo", memberId: "nuevo", password: "x" }));
    expect(prisma.apiKey.updateMany).toHaveBeenCalledWith({
      where: { communityId: "c1", revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it.each([
    [200, null],
    [401, new Date()],
  ])("responde %i según la suspensión de quien la creó", async (status, suspendedAt) => {
    prisma.apiKey.findUnique.mockResolvedValue({
      id: "k1",
      scope: "READ",
      revokedAt: null,
      lastUsedAt: new Date(),
      createdBy: { id: "user", name: "Ana", suspendedAt },
      community: { id: "c1", deletedAt: null, suspendedAt: null },
    });
    const GET = apiRoute("READ", async () => ({ ok: true }));
    const request = new Request("http://localhost/api", { headers: { authorization: `Bearer ${API_KEY_PREFIX}abc` } });
    expect((await GET(request, { params: Promise.resolve({}) })).status).toBe(status);
  });
});
