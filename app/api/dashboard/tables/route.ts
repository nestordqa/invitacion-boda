import { getDashboardContext, unauthorized } from "@/utils/dashboard";
import { NextRequest } from "next/server";

const guestFields = "id, name, passes_number, used_passes_confirmed, confirmation, groom_family, bride_family, friend, unlikely_to_attend";
const memberFields = "id, guest_id, name, table_id, confirmed_table_id";

type ListType = "all" | "confirmed";

function parseList(value: unknown): ListType {
  return value === "confirmed" ? "confirmed" : "all";
}

function canBeAssigned(guest: { confirmation: string; unlikely_to_attend: boolean }, list: ListType = "all") {
  if (list === "confirmed") return guest.confirmation === "confirmed";
  return guest.confirmation !== "declined" && !(guest.confirmation === "pending" && guest.unlikely_to_attend);
}

export async function GET(request: NextRequest) {
  const list = parseList(request.nextUrl.searchParams.get("list"));
  const tableKey = list === "confirmed" ? "confirmed_table_id" : "table_id";
  const dashboard = await getDashboardContext();
  if (!dashboard) return unauthorized();
  const { supabase } = dashboard;
  const [{ data: tables, error: tablesError }, { data: guests, error: guestsError }, { data: members, error: membersError }] = await Promise.all([
    supabase.from("wedding_tables").select("id, name, created_at").eq("list_type", list).order("created_at", { ascending: true }),
    supabase.from("guests").select(guestFields).order("name", { ascending: true }),
    supabase.from("guest_members").select(memberFields).order("name", { ascending: true }),
  ]);

  if (tablesError || guestsError || membersError) return Response.json({ error: (tablesError || guestsError || membersError)?.message }, { status: 500 });
  const assignableGuests = (guests || []).filter((guest) => canBeAssigned(guest));
  const eligibleGuests = (guests || []).filter((guest) => canBeAssigned(guest, list));
  const missingPrimaryMembers = assignableGuests
    .filter((guest) => !(members || []).some((member) => member.guest_id === guest.id && member.name.trim().toLocaleLowerCase() === guest.name.trim().toLocaleLowerCase()))
    .map((guest) => ({ guest_id: guest.id, name: guest.name }));
  let allMembers = members || [];
  if (missingPrimaryMembers.length) {
    const { data: createdMembers, error: createMembersError } = await supabase
      .from("guest_members")
      .insert(missingPrimaryMembers)
      .select(memberFields);
    if (createMembersError) return Response.json({ error: createMembersError.message }, { status: 500 });
    allMembers = [...allMembers, ...(createdMembers || [])];
  }
  // Cada lista guarda su mesa en una columna distinta; al cliente se le expone siempre como table_id.
  const membersWithGuest = allMembers.map((member) => ({
    id: member.id,
    guest_id: member.guest_id,
    name: member.name,
    table_id: member[tableKey],
    guest: (guests || []).find((guest) => guest.id === member.guest_id) || null,
  }));
  return Response.json({
    tables: (tables || []).map((table) => ({ ...table, members: membersWithGuest.filter((member) => member.table_id === table.id) })),
    unassigned: membersWithGuest.filter((member) => member.table_id === null && member.guest && canBeAssigned(member.guest, list)),
    invitations: eligibleGuests.map((guest) => ({ ...guest, registeredMembers: allMembers.filter((member) => member.guest_id === guest.id).length })),
  });
}

export async function POST(request: NextRequest) {
  const body = await request.json();
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) return Response.json({ error: "Ingresa un nombre para la mesa." }, { status: 400 });

  const dashboard = await getDashboardContext();
  if (!dashboard) return unauthorized();
  const { supabase } = dashboard;
  const { data, error } = await supabase.from("wedding_tables").insert({ name, list_type: parseList(body.list) }).select("id, name, created_at").single();
  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json({ table: { ...data, members: [] } }, { status: 201 });
}
