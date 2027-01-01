import { MembersAndRoles } from "@/features/workspaces/MembersSection";
import { getWorkspaceSettingsData } from "@/features/workspaces/data";
import { effectiveRoleKey } from "@/features/workspaces/permissions";
import {
  can,
  listWorkspaceRoles,
  requirePagePermission,
} from "@/features/workspaces/permissions-server";
import type { Metadata } from "next";
import { pageTitle } from "@/lib/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata(): Promise<Metadata> {
  return pageTitle("shell.settingsNav.members");
}

export default async function MembersSettingsPage() {
  await requirePagePermission("members:read");
  const [{ members, invitations, inviteLink, context, emailIdentity }, roles, canInvite, canEditMembers, canRemoveMembers, canManageInviteLinks, canRoles] =
    await Promise.all([
      getWorkspaceSettingsData(),
      listWorkspaceRoles(),
      can("members:invite"),
      can("members:edit"),
      can("members:remove"),
      can("invite_links:manage"),
      can("roles:manage"),
    ]);

  const assignableRoles = roles.map((role) => ({
    key: role.key,
    name: role.name,
  }));
  // A legacy key (`member`) shows as the built-in role it resolves to, so the
  // role select and the role counts agree with the member's real permissions.
  const roleKeys = roles.map((role) => role.key);
  const memberItems = members.map((member) => ({
    ...member,
    role: effectiveRoleKey(member.role, roleKeys),
  }));

  // Managing another member's account (reset password / edit profile) is
  // owner-only; never a grantable permission.
  const canManageMemberAccounts = context.roleKey === "owner";

  return (
    <MembersAndRoles
      members={memberItems}
      invitations={invitations}
      assignableRoles={assignableRoles}
      inviteLink={inviteLink}
      roles={roles}
      canInviteMembers={canInvite}
      canEditMembers={canEditMembers}
      canRemoveMembers={canRemoveMembers}
      canManageInviteLinks={canManageInviteLinks}
      canManageRoles={canRoles}
      canManageMemberAccounts={canManageMemberAccounts}
      canEditMemberAccess={canEditMembers}
      emailIdentity={emailIdentity}
    />
  );
}
