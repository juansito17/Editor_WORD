import React from 'react';

interface SidebarNavButtonProps {
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  onClick?: () => void;
  collapsed?: boolean;
  badge?: number;
  disabled?: boolean;
}

export function SidebarNavButton({
  icon,
  label,
  active,
  onClick,
  collapsed,
  badge,
  disabled,
}: SidebarNavButtonProps) {
  const badgeLabel = typeof badge === 'number' ? (badge > 99 ? '99+' : String(badge)) : null;

  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`group relative flex min-h-11 w-full items-center rounded-lg py-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 ${
        collapsed ? 'justify-center px-0 text-center' : 'gap-3 px-3 text-left'
      } ${
        active
          ? 'bg-indigo-50 text-indigo-700 shadow-sm ring-1 ring-indigo-100'
          : disabled
            ? 'cursor-not-allowed text-slate-300'
            : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950'
      }`}
      aria-label={label}
    >
      <span
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors ${
          active
            ? 'bg-white text-indigo-700 shadow-sm'
            : disabled
              ? 'bg-slate-50 text-slate-300'
              : 'bg-slate-100 text-slate-500 group-hover:bg-white group-hover:text-slate-800'
        }`}
      >
        {icon}
      </span>
      {!collapsed && (
        <>
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{label}</span>
          {badgeLabel && (
            <span
              className={`ml-auto flex h-6 min-w-6 items-center justify-center rounded-full px-2 text-[11px] font-semibold ${
                active
                  ? 'bg-indigo-600 text-white'
                  : disabled
                    ? 'bg-slate-100 text-slate-400'
                    : 'bg-white text-slate-600 ring-1 ring-slate-200'
              }`}
            >
              {badgeLabel}
            </span>
          )}
        </>
      )}
      {collapsed && (
        <div className="pointer-events-none absolute left-14 z-50 whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-lg transition-opacity group-hover:opacity-100">
          {label}
        </div>
      )}
    </button>
  );
}
