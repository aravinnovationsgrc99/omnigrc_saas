'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { ComplianceTaskDto, PaginatedComplianceTasksDto, ComplianceTaskSummaryDto, TaskStatus } from '@omnigrc/shared';

import { apiRequest } from '@/lib/api-client';
import { useToast } from '@/context/toast-context';
import { SkeletonBoard } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineErrorState } from '@/components/ui/inline-error-state';
import { TaskDrawer } from './task-drawer';
import { Plus, Search, Shield, Calendar } from 'lucide-react';
import { DEMO_COMPLIANCE_TASKS } from '@/lib/demo-data';
import { isStaticFallbackAllowed, SampleDataBanner } from '@/lib/demo-fallback';




const KANBAN_COLUMNS: Array<{ status: TaskStatus; title: string; color: string; border: string }> = [
  { status: TaskStatus.NOT_STARTED, title: 'Not Started', color: '#5B6672', border: '#D2D7D5' },
  { status: TaskStatus.IN_PROGRESS, title: 'In Progress', color: '#1E40AF', border: '#93C5FD' },
  { status: TaskStatus.UNDER_REVIEW, title: 'Under Review', color: '#B5750A', border: '#F8E2BC' },
  { status: TaskStatus.COMPLETE, title: 'Complete', color: '#0F6E6A', border: '#BEE3E0' },
];

function getOwnerInitials(name: string): string {
  if (!name) return 'U';
  const parts = name.trim().split(' ');
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return name.substring(0, 2).toUpperCase();
}

function getDueDateBadgeClass(dueDateStr?: string | null, status?: TaskStatus) {
  if (!dueDateStr) return null;
  if (status === TaskStatus.COMPLETE) {
    return { label: new Date(dueDateStr).toLocaleDateString(), className: 'omni-badge-teal' };
  }

  const due = new Date(dueDateStr);
  const now = new Date();
  const diffDays = Math.ceil((due.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays < 0) {
    return { label: `Overdue ${Math.abs(diffDays)}d`, className: 'omni-badge-rose' };
  } else if (diffDays <= 7) {
    return { label: `Due in ${diffDays}d`, className: 'omni-badge-amber' };
  } else {
    return { label: due.toLocaleDateString(), className: 'omni-badge-teal' };
  }
}

export interface ComplianceBoardViewProps {
  initialFilter?: string;
}

export function ComplianceBoardView({ initialFilter }: ComplianceBoardViewProps = {}) {
  const { showToast } = useToast();
  const [tasks, setTasks] = useState<ComplianceTaskDto[]>([]);
  const [summary, setSummary] = useState<ComplianceTaskSummaryDto>({ overdue: 0, due30: 0, due60: 0, due90: 0, totalOpen: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [usingSampleData, setUsingSampleData] = useState(false);

  // Filters & Search
  const [search, setSearch] = useState('');
  const [activeFilter, setActiveFilter] = useState<string>(initialFilter || 'ALL');
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);

  useEffect(() => {
    if (initialFilter) {
      setActiveFilter(initialFilter);
    }
  }, [initialFilter]);

  // Drawer state
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [selectedTask, setSelectedTask] = useState<ComplianceTaskDto | null>(null);

  const fetchTasksAndSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [tasksRes, summaryRes] = await Promise.all([
        apiRequest<PaginatedComplianceTasksDto>('/compliance-tasks?limit=150'),
        apiRequest<ComplianceTaskSummaryDto>('/compliance-tasks/dashboard-summary'),
      ]);
      if (tasksRes && tasksRes.items && tasksRes.items.length > 0) {
        setTasks(tasksRes.items);
        setSummary(summaryRes);
        setUsingSampleData(false);
      } else if (isStaticFallbackAllowed()) {
        setTasks(DEMO_COMPLIANCE_TASKS);
        setSummary({ overdue: 0, due30: 2, due60: 4, due90: 6, totalOpen: 5 });
        setUsingSampleData(true);
      } else {
        setTasks([]);
        setSummary(summaryRes || { overdue: 0, due30: 0, due60: 0, due90: 0, totalOpen: 0 });
        setUsingSampleData(false);
      }
    } catch (err: any) {
      if (isStaticFallbackAllowed()) {
        setTasks(DEMO_COMPLIANCE_TASKS);
        setSummary({ overdue: 0, due30: 2, due60: 4, due90: 6, totalOpen: 5 });
        setUsingSampleData(true);
      } else {
        setTasks([]);
        setSummary({ overdue: 0, due30: 0, due60: 0, due90: 0, totalOpen: 0 });
        setUsingSampleData(false);
        setError(err?.message || 'Unable to load compliance tasks.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTasksAndSummary();
  }, [fetchTasksAndSummary]);

  // Drag and Drop Handlers
  const handleDragStart = (e: React.DragEvent, taskId: string) => {
    setDraggedTaskId(taskId);
    e.dataTransfer.setData('text/plain', taskId);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleDrop = async (e: React.DragEvent, targetStatus: TaskStatus) => {
    e.preventDefault();
    const taskId = draggedTaskId || e.dataTransfer.getData('text/plain');
    if (!taskId) return;

    // Optimistic UI update
    setTasks((prev) =>
      prev.map((t) => (t.id === taskId ? { ...t, status: targetStatus } : t))
    );
    setDraggedTaskId(null);

    try {
      await apiRequest(`/compliance-tasks/${taskId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: targetStatus }),
      });
      showToast(`Task status updated to ${targetStatus.replace('_', ' ')}`);
      fetchTasksAndSummary();
    } catch {
      fetchTasksAndSummary(); // Revert on failure
    }
  };

  // Accessible Keyboard Move Handler
  const handleKeyboardMoveStatus = async (taskId: string, targetStatus: TaskStatus) => {
    setTasks((prev) =>
      prev.map((t) => (t.id === taskId ? { ...t, status: targetStatus } : t))
    );

    try {
      await apiRequest(`/compliance-tasks/${taskId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: targetStatus }),
      });
      showToast(`Task status updated to ${targetStatus.replace('_', ' ')}`);
      fetchTasksAndSummary();
    } catch {
      fetchTasksAndSummary();
    }
  };

  const handleOpenCreate = () => {
    setSelectedTask(null);
    setIsDrawerOpen(true);
  };

  const handleOpenEdit = (task: ComplianceTaskDto) => {
    setSelectedTask(task);
    setIsDrawerOpen(true);
  };

  const filteredTasks = tasks.filter((t) => {
    if (activeFilter === 'overdue') {
      const isOverdue = t.dueDate && new Date(t.dueDate) < new Date() && t.status !== TaskStatus.COMPLETE;
      if (!isOverdue) return false;
    } else if (activeFilter === 'upcoming') {
      const now = new Date();
      const in30d = t.dueDate && new Date(t.dueDate) >= now && (new Date(t.dueDate).getTime() - now.getTime()) <= 30 * 24 * 60 * 60 * 1000 && t.status !== TaskStatus.COMPLETE;
      if (!in30d) return false;
    } else if (activeFilter === 'completed') {
      if (t.status !== TaskStatus.COMPLETE) return false;
    }

    if (!search.trim()) return true;
    const s = search.toLowerCase().trim();
    return (
      t.title.toLowerCase().includes(s) ||
      t.owner.toLowerCase().includes(s) ||
      (t.description && t.description.toLowerCase().includes(s)) ||
      (t.controlName && t.controlName.toLowerCase().includes(s))
    );
  });

  return (
    <div className="omni-fade-in w-full max-w-7xl mx-auto px-4 sm:px-6 py-4 sm:py-8 overflow-x-hidden">
      {/* Header */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3 mb-5">
        <div>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">Compliance Board</h1>
            {usingSampleData && <SampleDataBanner />}
          </div>
            {activeFilter !== 'ALL' && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-teal-100 text-teal-800 border border-teal-200">
                Filter: {activeFilter}
                <button
                  onClick={() => setActiveFilter('ALL')}
                  className="ml-1 text-teal-600 hover:text-teal-900 font-bold"
                  title="Clear filter"
                >
                  ×
                </button>
              </span>
            )}
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Track compliance tasks, drag-and-drop workflow status, link Phase 4 Controls, and monitor 30/60/90 day rolling deadlines.
          </p>
        </div>
        <button
          onClick={handleOpenCreate}
          className="omni-btn-primary w-full md:w-auto justify-center shrink-0 flex items-center gap-1.5"
        >
          <Plus size={15} /> New Task
        </button>
      </div>

      {/* 30/60/90 Day Dashboard Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5 mb-6">
        <div
          onClick={() => setActiveFilter(activeFilter === 'overdue' ? 'ALL' : 'overdue')}
          className={`cursor-pointer transition-all ${activeFilter === 'overdue' ? 'ring-2 ring-rose-600 shadow-md' : 'hover:shadow-sm'}`}
          style={{
            flex: 1, minWidth: 160, background: '#FFFFFF', border: '1px solid #F1C7CC', borderRadius: 10, padding: '16px 20px',
          }}
          title="Click to filter overdue tasks"
        >
          <div style={{ fontSize: 12, fontWeight: 600, color: '#801F2B', textTransform: 'uppercase', letterSpacing: 0.5 }}>
            Overdue Tasks {activeFilter === 'overdue' && '✓'}
          </div>
          <div className="omni-mono" style={{ fontSize: 26, fontWeight: 700, color: '#801F2B', marginTop: 4 }}>
            {summary.overdue}
          </div>
          <div style={{ fontSize: 11.5, color: '#8B95A1', marginTop: 2 }}>Requires immediate action</div>
        </div>

        <div
          onClick={() => setActiveFilter(activeFilter === 'upcoming' ? 'ALL' : 'upcoming')}
          className={`cursor-pointer transition-all ${activeFilter === 'upcoming' ? 'ring-2 ring-amber-600 shadow-md' : 'hover:shadow-sm'}`}
          style={{
            flex: 1, minWidth: 160, background: '#FFFFFF', border: '1px solid #F8E2BC', borderRadius: 10, padding: '16px 20px',
          }}
          title="Click to filter tasks due in 30 days"
        >
          <div style={{ fontSize: 12, fontWeight: 600, color: '#8F5900', textTransform: 'uppercase', letterSpacing: 0.5 }}>
            Due in 30 Days {activeFilter === 'upcoming' && '✓'}
          </div>
          <div className="omni-mono" style={{ fontSize: 26, fontWeight: 700, color: '#8F5900', marginTop: 4 }}>
            {summary.due30}
          </div>
          <div style={{ fontSize: 11.5, color: '#8B95A1', marginTop: 2 }}>Short-term deliverables</div>
        </div>

        <div
          onClick={() => setActiveFilter(activeFilter === 'due60' ? 'ALL' : 'due60')}
          className={`cursor-pointer transition-all ${activeFilter === 'due60' ? 'ring-2 ring-slate-600 shadow-md' : 'hover:shadow-sm'}`}
          style={{
            flex: 1, minWidth: 160, background: '#FFFFFF', border: '1px solid #E2E6E4', borderRadius: 10, padding: '16px 20px',
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 600, color: '#5B6672', textTransform: 'uppercase', letterSpacing: 0.5 }}>
            Due in 60 Days
          </div>
          <div className="omni-mono" style={{ fontSize: 26, fontWeight: 700, color: '#1B2430', marginTop: 4 }}>
            {summary.due60}
          </div>
          <div style={{ fontSize: 11.5, color: '#8B95A1', marginTop: 2 }}>Medium-term roadmap</div>
        </div>

        <div
          onClick={() => setActiveFilter(activeFilter === 'completed' ? 'ALL' : 'completed')}
          className={`cursor-pointer transition-all ${activeFilter === 'completed' ? 'ring-2 ring-teal-600 shadow-md' : 'hover:shadow-sm'}`}
          style={{
            flex: 1, minWidth: 160, background: '#FFFFFF', border: '1px solid #BEE3E0', borderRadius: 10, padding: '16px 20px',
          }}
          title="Click to filter completed tasks"
        >
          <div style={{ fontSize: 12, fontWeight: 600, color: '#0C5A56', textTransform: 'uppercase', letterSpacing: 0.5 }}>
            Completed Tasks {activeFilter === 'completed' && '✓'}
          </div>
          <div className="omni-mono" style={{ fontSize: 26, fontWeight: 700, color: '#0C5A56', marginTop: 4 }}>
            {tasks.filter((t) => t.status === TaskStatus.COMPLETE).length}
          </div>
          <div style={{ fontSize: 11.5, color: '#8B95A1', marginTop: 2 }}>Fulfilled obligations</div>
        </div>
      </div>

      {/* Search Bar */}
      <div style={{
        display: 'flex', gap: 12, alignItems: 'center', marginBottom: 20,
        background: '#FFFFFF', padding: '12px 16px', border: '1px solid #E2E6E4', borderRadius: 8,
      }}>
        <div style={{ position: 'relative', flex: 1, minWidth: 200 }}>
          <Search size={15} color="#8B95A1" style={{ position: 'absolute', left: 10, top: 11 }} />
          <input
            className="omni-input"
            placeholder="Filter tasks by title, owner, or linked control..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ paddingLeft: 32 }}
            aria-label="Filter compliance tasks"
          />
        </div>
      </div>

      {/* Error state */}
      {error && (
        <InlineErrorState
          title="Failed to fetch compliance tasks"
          message={error}
          onRetry={fetchTasksAndSummary}
        />
      )}

      {/* 4-Column Kanban Board / Skeleton / Empty State */}
      {loading ? (
        <SkeletonBoard columns={4} />
      ) : tasks.length === 0 && !error ? (
        <EmptyState
          icon={Plus}
          title="No compliance tasks assigned"
          description={
            search
              ? 'No tasks match your search query. Clear search or add a new task.'
              : 'Create compliance tasks linked to controls and assign owners to drive your roadmap.'
          }
          actionLabel="New Task"
          onAction={handleOpenCreate}
        />
      ) : !error ? (
        <div className="overflow-x-auto pb-4">
          <div className="min-w-[900px] grid grid-cols-4 gap-4 items-start">
            {KANBAN_COLUMNS.map((col) => {
              const colTasks = filteredTasks.filter((t) => t.status === col.status);

              return (
                <div
                  key={col.status}
                  onDragOver={handleDragOver}
                  onDrop={(e) => handleDrop(e, col.status)}
                  style={{
                    background: '#F6F7F6', border: '1px solid #E2E6E4', borderRadius: 10,
                    padding: 14, minHeight: 480, display: 'flex', flexDirection: 'column',
                  }}
                >
                  {/* Column Header */}
                  <div style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14,
                    paddingBottom: 10, borderBottom: `2px solid ${col.border}`,
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 13.5, fontWeight: 700, color: col.color }}>{col.title}</span>
                      <span className="omni-mono" style={{
                        fontSize: 11, fontWeight: 700, background: '#FFFFFF', color: col.color,
                        padding: '2px 7px', borderRadius: 999, border: '1px solid #E2E6E4',
                      }}>
                        {colTasks.length}
                      </span>
                    </div>
                  </div>

                  {/* Column Task Cards */}
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {colTasks.map((task) => {
                      const dueBadge = getDueDateBadgeClass(task.dueDate, task.status);

                      return (
                        <div
                          key={task.id}
                          draggable
                          onDragStart={(e) => handleDragStart(e, task.id)}
                          onClick={() => handleOpenEdit(task)}
                          tabIndex={0}
                          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleOpenEdit(task); }}
                          style={{
                            background: '#FFFFFF', border: '1px solid #E2E6E4', borderRadius: 8,
                            padding: 14, cursor: 'grab', boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
                            transition: 'all .15s ease', position: 'relative',
                          }}
                          className="hover:border-teal-700 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-teal-700"
                        >
                          {/* Task Title */}
                          <div style={{ fontSize: 13.5, fontWeight: 600, color: '#1B2430', marginBottom: 8, lineHeight: 1.4 }}>
                            {task.title}
                          </div>

                          {/* Linked Control Pill */}
                          {task.controlName && (
                            <div className="omni-badge-teal" style={{ marginBottom: 10, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              <Shield size={11} /> {task.controlName}
                            </div>
                          )}

                          {/* Card Footer: Owner Initials + Due Date + Keyboard Move Select */}
                          <div style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 4,
                            paddingTop: 8, borderTop: '1px solid #EDEFED',
                          }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              {/* Owner Avatar Badge */}
                              <div style={{
                                width: 24, height: 24, borderRadius: 999, background: '#16233F', color: '#FFFFFF',
                                display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 10.5,
                              }} title={`Owner: ${task.owner}`}>
                                {getOwnerInitials(task.owner)}
                              </div>

                              {/* Due Date Badge */}
                              {dueBadge && (
                                <span className={dueBadge.className}>
                                  <Calendar size={10} /> {dueBadge.label}
                                </span>
                              )}
                            </div>

                            {/* Keyboard Move Column Select (Accessibility) */}
                            <select
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                e.stopPropagation();
                                handleKeyboardMoveStatus(task.id, e.target.value as TaskStatus);
                              }}
                              value={task.status}
                              aria-label={`Move status for task "${task.title}"`}
                              style={{
                                fontSize: 10.5, background: '#F6F7F6', border: '1px solid #E2E6E4', borderRadius: 4,
                                color: '#5B6672', cursor: 'pointer', padding: '1px 3px',
                              }}
                            >
                              <option value={TaskStatus.NOT_STARTED}>Not Started</option>
                              <option value={TaskStatus.IN_PROGRESS}>In Progress</option>
                              <option value={TaskStatus.UNDER_REVIEW}>Under Review</option>
                              <option value={TaskStatus.COMPLETE}>Complete</option>
                            </select>
                          </div>
                        </div>
                      );
                    })}

                    {colTasks.length === 0 && (
                      <div style={{
                        padding: '28px 12px', border: '1px dashed #D2D7D5', borderRadius: 8,
                        textAlign: 'center', color: '#8B95A1', fontSize: 12, background: '#FFFFFF',
                      }}>
                        No tasks in this stage
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Slide-over Drawer */}
      <TaskDrawer
        task={selectedTask}
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        onSuccess={fetchTasksAndSummary}
      />
    </div>
  );
}

