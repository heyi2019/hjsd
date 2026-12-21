import { api } from "./client";

export type PublicInvite = { expires: number | null; revision: string; code?: string | null };

export async function publicInvite(teamId: number, change?: { enabled: boolean; revision: string }) {
  const { data } = await api.post<PublicInvite>("/guest/public-invitation", { team_id: teamId, ...change });
  return data;
}
