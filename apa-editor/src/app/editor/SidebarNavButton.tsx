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
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`group relative flex w-full items-center gap-3 rounded-xl p-2.5 transition-all ${
        active
          ? 'bg-indigo-50 text-indigo-600 font-semibold'
          : disabled
            ? 'cursor-not-allowed text-slate-300'
            : 'text-slate-500 hover:bg-slate-50 hover:text-slate-900'
      }`}
    >
      <div className={`shrink-0 transition-transform group-hover:scale-110 ${active ? 'text-indigo-600' : ''}`}>
        {icon}
      </div>
      {!collapsed && (
        <>
          <span className="text-sm">{label}</span>
          {typeof badge === 'number' && (
            <span
              className={`ml-auto rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                active
                  ? 'bg-indigo-100 text-indigo-700'
                  : disabled
                    ? 'bg-slate-100 text-slate-400'
                    : 'bg-slate-100 text-slate-600'
              }`}
            >
              {badge}
            </span>
          )}
        </>
      )}
      {collapsed && (
        <div className="pointer-events-none absolute left-14 z-50 whitespace-nowrap rounded bg-slate-800 px-2 py-1 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100">
          {label}
        </div>
      )}
    </button>
  );
}
