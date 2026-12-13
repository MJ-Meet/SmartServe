import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  Clock,
  Loader2,
  MailPlus,
  RefreshCw,
  RotateCw,
  Search,
  ShieldAlert,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';
import teamIllustration from '../assets/illustrations/team-collaboration.webp';
import { Badge } from '../components/common/Badge';
import { Button } from '../components/common/Button';
import { AuthAlert } from '../components/auth/AuthAlert';
import { InviteStaffModal } from '../components/team/InviteStaffModal';
import { ConfirmActionDialog } from '../components/team/ConfirmActionDialog';
import { useAuth } from '../context/AuthContext';
import { useAppContext } from '../context/AppContext';
import {
  createStaffInvitation,
  fetchInvitationsList,
  fetchTeamDirectory,
  replaceStaffInvitation,
  revokeStaffInvitation,
  revokeStaffMember,
  updateStaffMemberRole,
} from '../services/staffService';
import {
  canActorManageInvitation,
  canActorManageMember,
  getAssignableRolesForActor,
} from '../utils/invitationFlow';
import { getRestaurantInitials, getRoleMeta } from '../utils/workspaceUtils';

const INVITATION_STATUS_BADGE = {
  pending: { label: 'Pending', tone: 'brand' },
  accepted: { label: 'Accepted', tone: 'success' },
  revoked: { label: 'Revoked', tone: 'danger' },
  expired: { label: 'Expired', tone: 'neutral' },
};

const isCanceledError = (err) =>
  Boolean(
    err &&
      (err.isCanceled ||
        err.name === 'CanceledError' ||
        err.name === 'AbortError' ||
        err.code === 'ERR_CANCELED' ||
        err.code === 'WORKSPACE_CHANGED' ||
        err.code === 'AUTH_IDENTITY_CHANGED' ||
        err.code === 'AUTH_BINDING_MISSING')
  );

export function TeamPage() {
  const { user } = useAuth();
  const { activeRestaurant, activeRole, workspaceGen, getTenantApiClient } = useAppContext();

  const [activeTab, setActiveTab] = useState('members'); // 'members' | 'invitations'
  const [members, setMembers] = useState([]);
  const [memberCounts, setMemberCounts] = useState({ total: 0, active: 0, revoked: 0 });
  const [invitations, setInvitations] = useState([]);
  const [invitationCounts, setInvitationCounts] = useState({ total: 0, pending: 0 });

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionBanner, setActionBanner] = useState('');

  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [memberStatusFilter, setMemberStatusFilter] = useState('active');
  const [inviteStatusFilter, setInviteStatusFilter] = useState('all');

  const [inviteModalOpen, setInviteModalOpen] = useState(false);
  const [inviteModalInitialResult, setInviteModalInitialResult] = useState(null);

  const [pendingConfirm, setPendingConfirm] = useState(null);
  const [confirmLoading, setConfirmLoading] = useState(false);
  const [confirmError, setConfirmError] = useState('');

  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef(null);

  const isAdmin = activeRole === 'owner' || activeRole === 'manager';
  const assignableRoles = useMemo(() => getAssignableRolesForActor(activeRole), [activeRole]);

  const loadTeamData = useCallback(async () => {
    if (!isAdmin || !activeRestaurant?.id) {
      setLoading(false);
      return;
    }

    const tenantClient = getTenantApiClient();
    if (!tenantClient) return;

    loadSeqRef.current += 1;
    const seq = loadSeqRef.current;

    if (loadAbortRef.current) {
      loadAbortRef.current.abort();
    }
    const controller = new AbortController();
    loadAbortRef.current = controller;

    setLoading(true);
    setLoadError('');

    try {
      const [teamData, invData] = await Promise.all([
        fetchTeamDirectory(tenantClient, { signal: controller.signal }),
        fetchInvitationsList(tenantClient, { signal: controller.signal }),
      ]);

      if (loadSeqRef.current !== seq || controller.signal.aborted) return;

      setMembers(teamData.members || []);
      setMemberCounts(teamData.counts || { total: 0, active: 0, revoked: 0 });
      setInvitations(invData.invitations || []);
      setInvitationCounts(invData.counts || { total: 0, pending: 0 });
    } catch (err) {
      if (loadSeqRef.current !== seq || controller.signal.aborted || isCanceledError(err)) {
        return;
      }
      setLoadError(err?.message || 'Unable to load restaurant team directory.');
    } finally {
      if (loadSeqRef.current === seq && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [isAdmin, activeRestaurant?.id, getTenantApiClient]);

  // Reload whenever verified restaurant or operational workspace generation changes
  useEffect(() => {
    setMembers([]);
    setInvitations([]);
    setActionBanner('');
    setPendingConfirm(null);
    setInviteModalOpen(false);
    setInviteModalInitialResult(null);

    if (isAdmin && activeRestaurant?.id) {
      loadTeamData();
    } else {
      setLoading(false);
    }

    return () => {
      loadSeqRef.current += 1;
      if (loadAbortRef.current) {
        loadAbortRef.current.abort();
        loadAbortRef.current = null;
      }
    };
  }, [activeRestaurant?.id, activeRole, workspaceGen, isAdmin, loadTeamData]);

  const filteredMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return members.filter((m) => {
      if (memberStatusFilter === 'active' && !m.isActive) return false;
      if (memberStatusFilter === 'revoked' && m.isActive) return false;
      if (roleFilter !== 'all' && m.role !== roleFilter) return false;
      if (!q) return true;
      return (
        String(m.fullName || '').toLowerCase().includes(q) ||
        String(m.role || '').toLowerCase().includes(q)
      );
    });
  }, [members, searchQuery, roleFilter, memberStatusFilter]);

  const filteredInvitations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return invitations.filter((inv) => {
      if (inviteStatusFilter !== 'all' && inv.status !== inviteStatusFilter) return false;
      if (roleFilter !== 'all' && inv.role !== roleFilter) return false;
      if (!q) return true;
      return (
        String(inv.recipientEmail || '').toLowerCase().includes(q) ||
        String(inv.role || '').toLowerCase().includes(q) ||
        String(inv.status || '').toLowerCase().includes(q)
      );
    });
  }, [invitations, searchQuery, roleFilter, inviteStatusFilter]);

  if (!activeRestaurant) return null;

  // Role-restricted fail-closed view for Kitchen & Waiter roles
  if (!isAdmin) {
    return (
      <section className="surface-card mx-auto max-w-xl space-y-5 p-6 sm:p-8">
        <div className="flex items-start gap-3.5">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-line bg-canvas text-[#9A2C1B]">
            <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-lg font-bold text-ink">Team administration restricted</h1>
            <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
              Your current <strong className="font-semibold text-ink">{getRoleMeta(activeRole).label}</strong> role
              does not include staff directory or invitation administration for {activeRestaurant.name}.
            </p>
          </div>
        </div>
        <Button as={Link} to={`/app/${activeRestaurant.id}/overview`} variant="secondary" size="md">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Return to workspace overview</span>
        </Button>
      </section>
    );
  }

  const handleCreateInvitation = async ({ email, role }) => {
    const tenantClient = getTenantApiClient();
    if (!tenantClient) throw new Error('Workspace session unavailable. Refresh and try again.');
    const result = await createStaffInvitation(tenantClient, { email, role });
    setActionBanner(`Invitation link generated for ${email} (${getRoleMeta(role).label}).`);
    await loadTeamData();
    return result;
  };

  const handleConfirmAction = async () => {
    if (!pendingConfirm || confirmLoading) return;
    const tenantClient = getTenantApiClient();
    if (!tenantClient) {
      setConfirmError('Workspace context changed. Please retry from the active workspace.');
      return;
    }

    setConfirmLoading(true);
    setConfirmError('');

    try {
      if (pendingConfirm.type === 'change_role') {
        await updateStaffMemberRole(
          tenantClient,
          pendingConfirm.membershipId,
          pendingConfirm.nextRole
        );
        setActionBanner(
          `Updated ${pendingConfirm.memberName}'s role to ${getRoleMeta(pendingConfirm.nextRole).label}.`
        );
      } else if (pendingConfirm.type === 'revoke_member') {
        await revokeStaffMember(tenantClient, pendingConfirm.membershipId);
        setActionBanner(`Revoked restaurant access for ${pendingConfirm.memberName}.`);
      } else if (pendingConfirm.type === 'revoke_invitation') {
        await revokeStaffInvitation(tenantClient, pendingConfirm.invitationId);
        setActionBanner(`Revoked pending invitation for ${pendingConfirm.recipientEmail}.`);
      } else if (pendingConfirm.type === 'replace_invitation') {
        const replaced = await replaceStaffInvitation(tenantClient, pendingConfirm.invitationId);
        setPendingConfirm(null);
        setInviteModalInitialResult(replaced);
        setInviteModalOpen(true);
        setActionBanner(
          `Replaced invitation for ${pendingConfirm.recipientEmail}. Copy the new link from the dialog.`
        );
        await loadTeamData();
        return;
      }

      setPendingConfirm(null);
      await loadTeamData();
    } catch (err) {
      if (isCanceledError(err)) {
        setPendingConfirm(null);
        return;
      }
      setConfirmError(err?.message || 'Unable to complete this action. Please try again.');
    } finally {
      setConfirmLoading(false);
    }
  };

  const onlySelfActive = !loading && memberCounts.active <= 1 && invitationCounts.pending === 0;

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.14em] text-brand-hover">
            Team &amp; Permissions · {activeRestaurant.name}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink sm:text-3xl">
            Team Management
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Invite staff with verified roles, monitor pending links, and manage active access.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => loadTeamData()}
            disabled={loading}
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setInviteModalInitialResult(null);
              setInviteModalOpen(true);
            }}
          >
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            <span>Invite staff</span>
          </Button>
        </div>
      </div>

      {/* Real Database Summary Strip (Zero Fake Statistics) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="surface-card flex items-center justify-between px-5 py-4">
          <div>
            <p className="text-xs font-medium text-ink-secondary">Active team members</p>
            <p className="mt-1 text-2xl font-bold text-ink">{memberCounts.active}</p>
          </div>
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-line bg-canvas text-ink-secondary">
            <Users className="h-5 w-5" aria-hidden="true" />
          </span>
        </div>

        <div className="surface-card flex items-center justify-between px-5 py-4">
          <div>
            <p className="text-xs font-medium text-ink-secondary">Pending invitations</p>
            <p className="mt-1 text-2xl font-bold text-ink">{invitationCounts.pending}</p>
          </div>
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-line bg-canvas text-brand-hover">
            <MailPlus className="h-5 w-5" aria-hidden="true" />
          </span>
        </div>

        <div className="surface-card flex items-center justify-between px-5 py-4">
          <div>
            <p className="text-xs font-medium text-ink-secondary">Your access level</p>
            <div className="mt-1.5">
              <Badge tone={getRoleMeta(activeRole).tone}>{getRoleMeta(activeRole).label}</Badge>
            </div>
          </div>
          <p className="max-w-[140px] text-right text-[11px] leading-snug text-ink-secondary">
            {activeRole === 'owner'
              ? 'Manage managers, kitchen & waiter staff'
              : 'Manage kitchen & waiter staff only'}
          </p>
        </div>
      </div>

      {actionBanner && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-2xl border border-[#BFE3CD] bg-[#E9F5EE] px-4 py-3 text-sm text-[#17603A]"
        >
          <span>{actionBanner}</span>
          <button
            type="button"
            onClick={() => setActionBanner('')}
            className="text-xs font-semibold underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {loadError && (
        <AuthAlert tone="error" title="Could not load team directory">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span>{loadError}</span>
            <Button type="button" variant="secondary" size="sm" onClick={() => loadTeamData()}>
              Retry
            </Button>
          </div>
        </AuthAlert>
      )}

      {/* Editorial Empty-Team Onboarding Callout (Only when Owner is the sole member & 0 invites) */}
      {onlySelfActive && !loadError && (
        <section className="surface-card grid items-center gap-6 overflow-hidden p-6 sm:grid-cols-[1.2fr_1fr] sm:p-7">
          <div className="space-y-3">
            <p className="font-mono text-xs uppercase tracking-[0.12em] text-brand-hover">
              Build Your Hospitality Team
            </p>
            <h2 className="text-lg font-bold text-ink">
              Invite managers, kitchen staff, and floor waiters
            </h2>
            <p className="text-sm leading-relaxed text-ink-secondary">
              Generate a 72-hour single-use invitation link bound to your colleague&apos;s email and
              role. Invited staff join {activeRestaurant.name} directly without creating a separate
              restaurant or consuming creation quotas.
            </p>
            <div className="pt-1">
              <Button
                type="button"
                size="md"
                onClick={() => {
                  setInviteModalInitialResult(null);
                  setInviteModalOpen(true);
                }}
              >
                <UserPlus className="h-4 w-4" aria-hidden="true" />
                <span>Send your first invitation</span>
              </Button>
            </div>
          </div>
          <div className="overflow-hidden rounded-2xl border border-line bg-[#F8F6F2]">
            <img
              src={teamIllustration}
              alt="Minimalist architectural illustration of a coordinated restaurant team"
              width="880"
              height="660"
              loading="lazy"
              className="aspect-[4/3] w-full object-cover"
            />
          </div>
        </section>
      )}

      {/* Tabs & Filters */}
      <section className="surface-card overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="inline-flex rounded-xl border border-line bg-canvas p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setActiveTab('members')}
              className={`rounded-lg px-3.5 py-2 transition-colors ${
                activeTab === 'members'
                  ? 'bg-ink text-canvas-surface'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              Team Members ({memberCounts.active})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('invitations')}
              className={`rounded-lg px-3.5 py-2 transition-colors ${
                activeTab === 'invitations'
                  ? 'bg-ink text-canvas-surface'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              Invitations ({invitationCounts.pending} pending)
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[180px] flex-1 sm:w-56">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={activeTab === 'members' ? 'Search team...' : 'Search invitations...'}
                aria-label="Search team or invitations"
                className="w-full rounded-xl border border-line bg-canvas py-2 pl-9 pr-3 text-xs text-ink placeholder:text-ink-muted focus:border-brand focus:outline-none"
              />
            </div>

            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              aria-label="Filter by role"
              className="rounded-xl border border-line bg-canvas px-3 py-2 text-xs font-medium text-ink focus:border-brand focus:outline-none"
            >
              <option value="all">All roles</option>
              {activeTab === 'members' && <option value="owner">Owner</option>}
              <option value="manager">Manager</option>
              <option value="kitchen">Kitchen</option>
              <option value="waiter">Waiter</option>
            </select>

            {activeTab === 'members' ? (
              <select
                value={memberStatusFilter}
                onChange={(e) => setMemberStatusFilter(e.target.value)}
                aria-label="Filter members by status"
                className="rounded-xl border border-line bg-canvas px-3 py-2 text-xs font-medium text-ink focus:border-brand focus:outline-none"
              >
                <option value="active">Active</option>
                <option value="revoked">Revoked</option>
                <option value="all">All statuses</option>
              </select>
            ) : (
              <select
                value={inviteStatusFilter}
                onChange={(e) => setInviteStatusFilter(e.target.value)}
                aria-label="Filter invitations by status"
                className="rounded-xl border border-line bg-canvas px-3 py-2 text-xs font-medium text-ink focus:border-brand focus:outline-none"
              >
                <option value="all">All statuses</option>
                <option value="pending">Pending</option>
                <option value="accepted">Accepted</option>
                <option value="revoked">Revoked</option>
                <option value="expired">Expired</option>
              </select>
            )}
          </div>
        </div>

        {/* Loading State */}
        {loading ? (
          <div className="flex items-center justify-center gap-2.5 p-10 text-sm text-ink-secondary" role="status">
            <Loader2 className="h-4 w-4 animate-spin text-brand" aria-hidden="true" />
            <span>Loading verified team directory...</span>
          </div>
        ) : activeTab === 'members' ? (
          /* TEAM MEMBERS LIST (Responsive Table on md+, Cards on mobile) */
          filteredMembers.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm font-semibold text-ink">No matching team members</p>
              <p className="mt-1 text-xs text-ink-secondary">
                Adjust your search or status filter to view other memberships.
              </p>
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-line bg-canvas-subtle/60 text-xs font-semibold uppercase tracking-wider text-ink-secondary">
                      <th className="px-6 py-3">Member</th>
                      <th className="px-4 py-3">Role</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Joined</th>
                      <th className="px-6 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {filteredMembers.map((member) => {
                      const isSelf = member.userId === user?.id;
                      const manageable = canActorManageMember(activeRole, member, user?.id);
                      const roleMeta = getRoleMeta(member.role);

                      return (
                        <tr key={member.membershipId} className="hover:bg-canvas-subtle/30">
                          <td className="px-6 py-3.5">
                            <div className="flex items-center gap-3">
                              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-canvas text-xs font-bold text-ink">
                                {getRestaurantInitials(member.fullName)}
                              </span>
                              <div className="min-w-0">
                                <p className="truncate font-semibold text-ink">
                                  {member.fullName}{' '}
                                  {isSelf && (
                                    <span className="ml-1 text-xs font-normal text-ink-secondary">
                                      (You)
                                    </span>
                                  )}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3.5">
                            {manageable ? (
                              <select
                                aria-label={`Change role for ${member.fullName}`}
                                value={member.role}
                                onChange={(e) => {
                                  const nextRole = e.target.value;
                                  if (nextRole !== member.role) {
                                    setConfirmError('');
                                    setPendingConfirm({
                                      type: 'change_role',
                                      membershipId: member.membershipId,
                                      memberName: member.fullName,
                                      nextRole,
                                      title: `Change ${member.fullName}'s role?`,
                                      description: `Update ${member.fullName} from ${roleMeta.label} to ${getRoleMeta(nextRole).label} for ${activeRestaurant.name}.`,
                                      confirmLabel: 'Update role',
                                      tone: 'brand',
                                    });
                                  }
                                }}
                                className="rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs font-semibold text-ink focus:border-brand focus:outline-none"
                              >
                                {assignableRoles.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <Badge tone={roleMeta.tone}>{roleMeta.label}</Badge>
                            )}
                          </td>
                          <td className="px-4 py-3.5">
                            <Badge tone={member.isActive ? 'success' : 'danger'}>
                              {member.isActive ? 'Active' : 'Revoked'}
                            </Badge>
                          </td>
                          <td className="px-4 py-3.5 text-xs text-ink-secondary">
                            {member.createdAt ? new Date(member.createdAt).toLocaleDateString() : '—'}
                          </td>
                          <td className="px-6 py-3.5 text-right">
                            {manageable ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  setConfirmError('');
                                  setPendingConfirm({
                                    type: 'revoke_member',
                                    membershipId: member.membershipId,
                                    memberName: member.fullName,
                                    title: `Revoke access for ${member.fullName}?`,
                                    description: `${member.fullName} will immediately lose access to ${activeRestaurant.name}. You can reinvite them later if needed.`,
                                    confirmLabel: 'Revoke access',
                                    tone: 'danger',
                                  });
                                }}
                                className="text-[#9A2C1B] hover:bg-[#FDF1EF]"
                              >
                                <UserMinus className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Revoke</span>
                              </Button>
                            ) : (
                              <span className="text-xs text-ink-muted">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Cards */}
              <ul className="divide-y divide-line md:hidden">
                {filteredMembers.map((member) => {
                  const isSelf = member.userId === user?.id;
                  const manageable = canActorManageMember(activeRole, member, user?.id);
                  const roleMeta = getRoleMeta(member.role);

                  return (
                    <li key={member.membershipId} className="space-y-3 p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-ink">
                            {member.fullName}{' '}
                            {isSelf && <span className="text-xs font-normal text-ink-secondary">(You)</span>}
                          </p>
                          <p className="mt-0.5 text-xs text-ink-secondary">
                            Joined {member.createdAt ? new Date(member.createdAt).toLocaleDateString() : '—'}
                          </p>
                        </div>
                        <Badge tone={member.isActive ? 'success' : 'danger'}>
                          {member.isActive ? 'Active' : 'Revoked'}
                        </Badge>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        {manageable ? (
                          <select
                            aria-label={`Change role for ${member.fullName}`}
                            value={member.role}
                            onChange={(e) => {
                              const nextRole = e.target.value;
                              if (nextRole !== member.role) {
                                setConfirmError('');
                                setPendingConfirm({
                                  type: 'change_role',
                                  membershipId: member.membershipId,
                                  memberName: member.fullName,
                                  nextRole,
                                  title: `Change ${member.fullName}'s role?`,
                                  description: `Update ${member.fullName} from ${roleMeta.label} to ${getRoleMeta(nextRole).label}.`,
                                  confirmLabel: 'Update role',
                                  tone: 'brand',
                                });
                              }
                            }}
                            className="rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs font-semibold text-ink"
                          >
                            {assignableRoles.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <Badge tone={roleMeta.tone}>{roleMeta.label}</Badge>
                        )}

                        {manageable && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setConfirmError('');
                              setPendingConfirm({
                                type: 'revoke_member',
                                membershipId: member.membershipId,
                                memberName: member.fullName,
                                title: `Revoke access for ${member.fullName}?`,
                                description: `${member.fullName} will immediately lose access to ${activeRestaurant.name}.`,
                                confirmLabel: 'Revoke access',
                                tone: 'danger',
                              });
                            }}
                            className="text-[#9A2C1B]"
                          >
                            <UserMinus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Revoke</span>
                          </Button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )
        ) : (
          /* INVITATIONS LIST */
          filteredInvitations.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-sm font-semibold text-ink">No invitations found</p>
              <p className="text-xs text-ink-secondary">
                Create a secure invitation link to add managers, kitchen staff, or waiters.
              </p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setInviteModalInitialResult(null);
                  setInviteModalOpen(true);
                }}
              >
                <UserPlus className="h-4 w-4" aria-hidden="true" />
                <span>Invite staff</span>
              </Button>
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {filteredInvitations.map((inv) => {
                const statusMeta = INVITATION_STATUS_BADGE[inv.status] || {
                  label: inv.status,
                  tone: 'neutral',
                };
                const roleMeta = getRoleMeta(inv.role);
                const canManage = canActorManageInvitation(activeRole, inv);
                const isPending = inv.status === 'pending';

                return (
                  <li
                    key={inv.id}
                    className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate font-mono text-xs font-semibold text-ink sm:text-sm">
                          {inv.recipientEmail}
                        </p>
                        <Badge tone={roleMeta.tone}>{roleMeta.label}</Badge>
                        <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
                      </div>
                      <p className="flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
                        <span>Invited by {inv.inviterName || 'Administrator'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" aria-hidden="true" />
                          {inv.status === 'accepted' && inv.acceptedAt
                            ? `Accepted ${new Date(inv.acceptedAt).toLocaleDateString()}`
                            : inv.status === 'revoked' && inv.revokedAt
                              ? `Revoked ${new Date(inv.revokedAt).toLocaleDateString()}`
                              : `Expires ${new Date(inv.expiresAt).toLocaleString()}`}
                        </span>
                      </p>
                    </div>

                    {isPending && canManage && (
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setConfirmError('');
                            setPendingConfirm({
                              type: 'replace_invitation',
                              invitationId: inv.id,
                              recipientEmail: inv.recipientEmail,
                              title: 'Replace pending invitation link?',
                              description: `Replacing this invitation revokes the previous link for ${inv.recipientEmail} and generates a fresh 72-hour link.`,
                              confirmLabel: 'Replace link',
                              tone: 'brand',
                            });
                          }}
                        >
                          <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Replace link</span>
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setConfirmError('');
                            setPendingConfirm({
                              type: 'revoke_invitation',
                              invitationId: inv.id,
                              recipientEmail: inv.recipientEmail,
                              title: 'Revoke invitation?',
                              description: `Revoke the pending ${roleMeta.label} invitation for ${inv.recipientEmail}. The existing link will immediately stop working.`,
                              confirmLabel: 'Revoke invitation',
                              tone: 'danger',
                            });
                          }}
                          className="text-[#9A2C1B] hover:bg-[#FDF1EF]"
                        >
                          Revoke
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )
        )}
      </section>

      <InviteStaffModal
        open={inviteModalOpen}
        restaurantName={activeRestaurant.name}
        actorRole={activeRole}
        initialResult={inviteModalInitialResult}
        onSubmitInvitation={handleCreateInvitation}
        onClose={() => {
          setInviteModalOpen(false);
          setInviteModalInitialResult(null);
        }}
      />

      <ConfirmActionDialog
        open={Boolean(pendingConfirm)}
        title={pendingConfirm?.title || ''}
        description={pendingConfirm?.description || ''}
        confirmLabel={pendingConfirm?.confirmLabel || 'Confirm'}
        tone={pendingConfirm?.tone || 'danger'}
        loading={confirmLoading}
        error={confirmError}
        onConfirm={handleConfirmAction}
        onCancel={() => {
          if (!confirmLoading) {
            setPendingConfirm(null);
            setConfirmError('');
          }
        }}
      />
    </div>
  );
}
