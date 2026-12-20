import { uiStyle } from "@/lib/ui-refresh";
import { useState, useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCompany } from "../context/CompanyContext";
import { useDialogActions } from "../context/DialogContext";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { useCloudInstance } from "../hooks/useCloudInstance";
import { useCompanyLifecycleAccess } from "../hooks/useCompanyLifecycleAccess";
import { usePageContentReady } from "../hooks/usePageContentReady";
import { companiesApi } from "../api/companies";
import { describeError } from "@/api/errors";
import { queryKeys } from "../lib/queryKeys";
import { QueryErrorState } from "../components/QueryView";
import { formatCents, relativeTime } from "../lib/utils";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import {
  Pencil,
  Check,
  X,
  Plus,
  MoreHorizontal,
  Trash2,
  Users,
  CircleDot,
  DollarSign,
  Calendar,
  ArchiveRestore,
} from "lucide-react";

export function Companies() {
  const {
    companies,
    selectedCompanyId,
    setSelectedCompanyId,
    loading,
    error,
    retryCompanies,
  } = useCompany();
  const { openOnboarding } = useDialogActions();
  const { setBreadcrumbs } = useBreadcrumbs();
  const queryClient = useQueryClient();
  // A cloud stack holds exactly one company; creating another is a 403 floor
  // server-side, so the wizard entry point is hidden rather than dead-ending.
  const isCloud = Boolean(useCloudInstance());
  const lifecycleAccess = useCompanyLifecycleAccess();

  const { data: stats } = useQuery({
    queryKey: queryKeys.companies.stats,
    queryFn: () => companiesApi.stats(),
  });

  usePageContentReady(!loading);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [confirmEmptyArchive, setConfirmEmptyArchive] = useState(false);

  // Bulk archive-management state (SOAA-251): selected companies for bulk
  // archive / restore / delete, plus the empty-archive confirmation guard.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const editMutation = useMutation({
    mutationFn: ({ id, newName }: { id: string; newName: string }) =>
      companiesApi.update(id, { name: newName }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.companies.all });
      setEditingId(null);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => companiesApi.remove(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.companies.all });
      queryClient.invalidateQueries({ queryKey: queryKeys.companies.stats });
      setConfirmDeleteId(null);
    },
  });

  // Unarchiving previously had no UI at all: archiving happens in company
  // settings, but an archived company disappears from the sidebar switcher,
  // so its settings page — and with it any way back — was only reachable by
  // hand-typed URL. This list is the one place that still shows archived
  // companies, so restoration lives here.
  const unarchiveMutation = useMutation({
    mutationFn: (id: string) => companiesApi.update(id, { status: "active" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.companies.all });
      queryClient.invalidateQueries({ queryKey: queryKeys.companies.stats });
    },
  });

  // Bulk mutations for archive management. The server exposes per-company
  // archive / restore / delete endpoints, so a bulk operation fans out to one
  // call per selected company.
  const bulkArchiveMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) {
        await companiesApi.archive(id);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.companies.all });
      queryClient.invalidateQueries({ queryKey: queryKeys.companies.stats });
      setSelectedIds(new Set());
    },
  });

  const bulkRestoreMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) {
        await companiesApi.update(id, { status: "active" });
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.companies.all });
      queryClient.invalidateQueries({ queryKey: queryKeys.companies.stats });
      setSelectedIds(new Set());
    },
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) {
        await companiesApi.remove(id);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.companies.all });
      queryClient.invalidateQueries({ queryKey: queryKeys.companies.stats });
      setSelectedIds(new Set());
      setConfirmBulkDelete(false);
    },
  });

  // Empty archive restores every archived company back to active, emptying the
  // archive without losing data.
  const emptyArchiveMutation = useMutation({
    mutationFn: async () => {
      const archived = companies.filter((c) => c.status === "archived");
      for (const company of archived) {
        await companiesApi.update(company.id, { status: "active" });
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.companies.all });
      queryClient.invalidateQueries({ queryKey: queryKeys.companies.stats });
      setConfirmEmptyArchive(false);
    },
  });

  useEffect(() => {
    setBreadcrumbs([{ label: "Organizations" }]);
  }, [setBreadcrumbs]);

  function startEdit(companyId: string, currentName: string) {
    setEditingId(companyId);
    setEditName(currentName);
  }

  function saveEdit() {
    if (!editingId || !editName.trim()) return;
    editMutation.mutate({ id: editingId, newName: editName.trim() });
  }

  function cancelEdit() {
    setEditingId(null);
    setEditName("");
  }

  function toggleSelection(companyId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(companyId)) next.delete(companyId);
      else next.add(companyId);
      return next;
    });
  }

  function toggleSelectAll() {
    if (companies.length > 0 && selectedIds.size === companies.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(companies.map((c) => c.id)));
    }
  }

  function isSelected(companyId: string) {
    return selectedIds.has(companyId);
  }

  const selectedCompanies = companies.filter((c) => selectedIds.has(c.id));
  const selectedActive = selectedCompanies.filter((c) => c.status !== "archived");
  const selectedArchived = selectedCompanies.filter((c) => c.status === "archived");
  const hasSelection = selectedIds.size > 0;

  const archiveableSelected = selectedActive.filter(
    (c) => lifecycleAccess.accessFor(c.id).canArchive,
  );
  const restorableSelected = selectedArchived.filter(
    (c) => lifecycleAccess.accessFor(c.id).canArchive,
  );
  const deletableSelected = selectedCompanies.filter(
    (c) => lifecycleAccess.accessFor(c.id).canDelete,
  );
  const archivedCompanies = companies.filter((c) => c.status === "archived");

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          {hasSelection && (
            <Button
              size="sm"
              variant="outline"
              onClick={toggleSelectAll}
              disabled={companies.length === 0}
            >
              {selectedIds.size === companies.length && companies.length > 0
                ? "Select none"
                : "Select all"}
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
          {hasSelection && (
            <>
              <span className="text-sm text-muted-foreground shrink-0">
                {selectedIds.size} selected
              </span>
              {selectedActive.length > 0 && archiveableSelected.length > 0 && (
                <Button
                  size="sm"
                  onClick={() => bulkArchiveMutation.mutate(selectedActive.map((c) => c.id))}
                  disabled={bulkArchiveMutation.isPending}
                >
                  {bulkArchiveMutation.isPending ? "Archiving…" : "Archive selected"}
                </Button>
              )}
              {selectedArchived.length > 0 && restorableSelected.length > 0 && (
                <Button
                  size="sm"
                  onClick={() => bulkRestoreMutation.mutate(selectedArchived.map((c) => c.id))}
                  disabled={bulkRestoreMutation.isPending}
                >
                  {bulkRestoreMutation.isPending ? "Restoring…" : "Restore selected"}
                </Button>
              )}
              {deletableSelected.length > 0 && (
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => setConfirmBulkDelete(true)}
                  disabled={bulkDeleteMutation.isPending}
                >
                  {bulkDeleteMutation.isPending ? "Deleting…" : "Delete selected"}
                </Button>
              )}
            </>
          )}
          {!hasSelection && (
            <>
              {isCloud ? null : (
                <Button size="sm" onClick={() => openOnboarding()}>
                  <Plus className="h-3.5 w-3.5 mr-1.5" />
                  New Organization
                </Button>
              )}
              {archivedCompanies.length > 0 && (
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => setConfirmEmptyArchive(true)}
                  disabled={emptyArchiveMutation.isPending}
                >
                  {emptyArchiveMutation.isPending ? "Emptying…" : "Empty archive"}
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {hasSelection && (
        <div className="min-h-6">
          <p className="text-sm text-muted-foreground">
            Use the checkboxes above each organization to change the selection.
          </p>
        </div>
      )}

      <div className="min-h-6">
        {!hasSelection && loading && (
          <p className="text-sm text-muted-foreground">Loading organizations...</p>
        )}
        {!hasSelection && error ? (
          <QueryErrorState size="inline" error={error} action="load organizations" onRetry={() => void retryCompanies()} />
        ) : null}
      </div>

      <div className="grid gap-4">
        {companies.map((company) => {
          const selected = company.id === selectedCompanyId;
          const isEditing = editingId === company.id;
          const isConfirmingDelete = confirmDeleteId === company.id;
          const isCompanySelected = isSelected(company.id);
          const { canArchive, canDelete } = lifecycleAccess.accessFor(company.id);
          const actionError = deleteMutation.variables === company.id && deleteMutation.error
            ? deleteMutation.error
            : unarchiveMutation.variables === company.id ? unarchiveMutation.error : null;
          const companyStats = stats?.[company.id];
          const agentCount = companyStats?.agentCount ?? 0;
          const issueCount = companyStats?.issueCount ?? 0;
          const budgetPct =
            company.budgetMonthlyCents > 0
              ? Math.round(
                  (company.spentMonthlyCents / company.budgetMonthlyCents) * 100,
                )
              : 0;

          return (
            <Card
              key={company.id}
              role="button"
              tabIndex={0}
              onClick={() => {
                if (hasSelection) {
                  toggleSelection(company.id);
                  return;
                }
                setSelectedCompanyId(company.id);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  if (hasSelection) {
                    toggleSelection(company.id);
                    return;
                  }
                  setSelectedCompanyId(company.id);
                }
              }}
              interactive
              className={`block group text-left p-5 ${
                isCompanySelected
                  ? "border-primary ring-2 ring-primary bg-muted/50"
                  : selected
                    ? "border-primary ring-1 ring-primary hover:border-primary"
                    : ""
              }`}
            >
              {/* Header row: selection + name + menu */}
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2 shrink-0">
                  <Checkbox
                    checked={isCompanySelected}
                    onCheckedChange={() => {
                      toggleSelection(company.id);
                    }}
                    aria-label={`Select ${company.name}`}
                  />
                </div>
                <div className="flex-1 min-w-0">
                  {isEditing ? (
                    <div
                      className="flex items-center gap-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Input
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="h-7 text-sm"
                        autoFocus
                        onKeyDown={(e) => {
                          if (e.key === "Enter") saveEdit();
                          if (e.key === "Escape") cancelEdit();
                        }}
                      />
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={saveEdit}
                        disabled={editMutation.isPending}
                      >
                        <Check className={uiStyle("h-3.5 w-3.5 text-green-500", "h-3.5 w-3.5 text-success")} />
                      </Button>
                      <Button variant="ghost" size="icon-xs" onClick={cancelEdit}>
                        <X className="h-3.5 w-3.5 text-muted-foreground" />
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <h3 className="font-semibold text-base">{company.name}</h3>
                      <Badge variant="ghost"
                        className={`text-(length:--text-micro) ${
                          company.status === "active"
                            ? uiStyle("bg-green-500/10 text-green-600 dark:text-green-400", "bg-success-surface text-success")
                            : company.status === "paused"
                              ? uiStyle("bg-yellow-500/10 text-yellow-600 dark:text-yellow-400", "bg-warning-surface text-warning")
                              : "bg-muted text-muted-foreground"
                        }`}
                      >
                        {company.status}
                      </Badge>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className="text-muted-foreground opacity-0 group-hover:opacity-100"
                        onClick={(e) => {
                          e.stopPropagation();
                          startEdit(company.id, company.name);
                        }}
                      >
                        <Pencil className="h-3 w-3" />
                      </Button>
                    </div>
                  )}
                  {company.description && !isEditing && (
                    <p className="text-sm text-muted-foreground mt-1 line-clamp-2">
                      {company.description}
                    </p>
                  )}
                </div>

                {/* Three-dot menu */}
                <div onClick={(e) => e.stopPropagation()}>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className="text-muted-foreground opacity-0 group-hover:opacity-100 data-[state=open]:opacity-100"
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onClick={() => startEdit(company.id, company.name)}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Rename
                      </DropdownMenuItem>
                      {company.status === "archived" && canArchive && (
                        <DropdownMenuItem
                          disabled={unarchiveMutation.isPending}
                          onClick={() => unarchiveMutation.mutate(company.id)}
                        >
                          <ArchiveRestore className="h-3.5 w-3.5" />
                          Unarchive
                        </DropdownMenuItem>
                      )}
                      {canDelete && (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            onClick={() => setConfirmDeleteId(company.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Delete Organization
                          </DropdownMenuItem>
                        </>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>

              {/* Stats row */}
              <div className="flex items-center gap-3 sm:gap-5 mt-4 text-sm text-muted-foreground flex-wrap">
                <div className="flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5" />
                  <span>
                    {agentCount} {agentCount === 1 ? "agent" : "agents"}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <CircleDot className="h-3.5 w-3.5" />
                  <span>
                    {issueCount} {issueCount === 1 ? "task" : "tasks"}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 tabular-nums">
                  <DollarSign className="h-3.5 w-3.5" />
                  <span>
                    {formatCents(company.spentMonthlyCents)}
                    {company.budgetMonthlyCents > 0
                      ? <> / {formatCents(company.budgetMonthlyCents)} <span className="text-xs">({budgetPct}%)</span></>
                      : <span className="text-xs ml-1">Unlimited budget</span>}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 ml-auto">
                  <Calendar className="h-3.5 w-3.5" />
                  <span>Created {relativeTime(company.createdAt)}</span>
                </div>
              </div>

              {/* Delete confirmation */}
              {isConfirmingDelete && (
                <div
                  className="mt-4 flex items-center justify-between bg-destructive/5 border border-destructive/20 rounded-md px-4 py-3"
                  onClick={(e) => e.stopPropagation()}
                >
                  <p className="text-sm text-destructive font-medium">
                    Delete this organization and all its data? This cannot be undone.
                  </p>
                  <div className="flex items-center gap-2 ml-4 shrink-0">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setConfirmDeleteId(null)}
                      disabled={deleteMutation.isPending}
                    >
                      Cancel
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => deleteMutation.mutate(company.id)}
                      disabled={deleteMutation.isPending}
                    >
                      {deleteMutation.isPending ? "Deleting…" : "Delete"}
                    </Button>
                  </div>
                </div>
              )}
              {actionError && (
                <p role="alert" className="mt-3 text-sm text-destructive">
                  {describeError(actionError).body}
                </p>
              )}
            </Card>
          );
        })}
      </div>

      {/* Bulk delete confirmation */}
      {confirmBulkDelete && (
        <div
          className="mt-6 flex items-center justify-between bg-destructive/5 border border-destructive/20 rounded-md px-4 py-3"
          onClick={(e) => e.stopPropagation()}
        >
          <p className="text-sm text-destructive font-medium">
            Delete {deletableSelected.length} selected organization(s) and all their data? This cannot be undone.
          </p>
          <div className="flex items-center gap-2 ml-4 shrink-0">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setConfirmBulkDelete(false)}
              disabled={bulkDeleteMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => bulkDeleteMutation.mutate(deletableSelected.map((c) => c.id))}
              disabled={bulkDeleteMutation.isPending}
            >
              {bulkDeleteMutation.isPending ? "Deleting…" : "Delete"}
            </Button>
          </div>
        </div>
      )}

      {/* Empty archive confirmation */}
      {confirmEmptyArchive && (
        <div
          className="mt-6 flex items-center justify-between bg-destructive/5 border border-destructive/20 rounded-md px-4 py-3"
          onClick={(e) => e.stopPropagation()}
        >
          <p className="text-sm text-destructive font-medium">
            Restore all {archivedCompanies.length} archived organization(s) back to active and empty the archive?
          </p>
          <div className="flex items-center gap-2 ml-4 shrink-0">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setConfirmEmptyArchive(false)}
              disabled={emptyArchiveMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => emptyArchiveMutation.mutate()}
              disabled={emptyArchiveMutation.isPending}
            >
              {emptyArchiveMutation.isPending ? "Emptying…" : "Empty archive"}
            </Button>
          </div>
        </div>
      )}

      {actionError && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {describeError(actionError).body}
        </p>
      )}
    </div>
  );
}
