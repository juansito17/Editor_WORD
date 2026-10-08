import React from 'react';
import { CheckCircle2, MoreHorizontal, User, Sparkles, Trash2 } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';

export interface Comment {
  id: string;
  text: string;
  blockIndices: number[];
  selection: string;
  status: 'pending' | 'completed';
  author?: string;
  date?: string;
}

interface CardProps {
  comment: Comment;
  isSelected: boolean;
  onSelect: (comment: Comment) => void;
  onSolve: (comment: Comment) => void;
  onComplete: (comment: Comment) => void;
  onDelete?: (comment: Comment) => void;
  isAutoResolved?: boolean;
}

export const CommentCard: React.FC<CardProps> = ({ comment, isSelected, onSelect, onSolve, onComplete, onDelete, isAutoResolved }) => {
  const [menuOpen, setMenuOpen] = React.useState(false);
  const menuRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!menuOpen) return;
    const close = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menuOpen]);

  const formattedDate = comment.date
    ? (() => {
        try {
          return new Date(comment.date).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
        } catch {
          return comment.date;
        }
      })()
    : null;

  return (
    <motion.div
      layout
      initial={{ opacity: 0, x: 20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 20 }}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(comment);
      }}
      className={`relative w-72 rounded-xl p-4 transition-all duration-300 cursor-pointer mb-2 border ${
        isSelected
          ? 'bg-white border-blue-400 shadow-xl ring-2 ring-blue-100 scale-[1.02] z-10'
          : 'bg-neutral-50/80 border-neutral-200 hover:bg-white hover:border-neutral-300 shadow-sm hover:shadow-md'
      } ${comment.status === 'completed' ? 'opacity-50' : ''} ${isAutoResolved ? 'ring-2 ring-green-400' : ''}`}
    >
      <div className="flex items-start gap-3">
        {/* User Icon Circle */}
        <div className="w-8 h-8 rounded-full bg-neutral-100 flex items-center justify-center flex-shrink-0 border border-neutral-200">
          <User className="w-4 h-4 text-neutral-400" />
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between mb-1">
            <div className="flex flex-col min-w-0">
              <span className="text-[10px] font-black text-neutral-500 uppercase tracking-widest truncate">
                {comment.author || 'REVISIÓN APA'}
              </span>
              {formattedDate && (
                <span className="text-[9px] text-neutral-400 leading-tight">{formattedDate}</span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {comment.status === 'completed' && <CheckCircle2 className="w-3.5 h-3.5 text-green-500" />}
              {onDelete && (
                <div ref={menuRef} className="relative">
                  <button
                    onClick={(e) => { e.stopPropagation(); setMenuOpen(open => !open); }}
                    className="p-1 hover:bg-neutral-100 rounded transition-colors text-neutral-400"
                    title="Opciones"
                    aria-label="Opciones del comentario"
                    aria-expanded={menuOpen}
                  >
                    <MoreHorizontal className="w-3.5 h-3.5" />
                  </button>
                  {menuOpen && (
                    <div
                      className="absolute right-0 top-7 z-30 min-w-36 rounded-lg border border-slate-200 bg-white p-1 shadow-xl"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        onClick={() => { setMenuOpen(false); onDelete(comment); }}
                        className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-red-600 transition hover:bg-red-50"
                      >
                        <Trash2 className="h-4 w-4" />
                        <span>Borrar</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <p className="text-[13px] text-neutral-700 font-medium leading-snug mb-3">
            {comment.text}
          </p>

          <AnimatePresence>
            {isSelected && comment.status !== 'completed' && (
              <motion.div 
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                className="overflow-hidden"
              >
                <div className="bg-neutral-100/50 rounded-lg p-3 mb-3 border border-neutral-200/50">
                   <p className="text-[11px] text-neutral-500 italic line-clamp-2 leading-relaxed">
                     "{comment.selection}"
                   </p>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={(e) => { e.stopPropagation(); onSolve(comment); }}
                    className="flex-1 bg-blue-600 hover:bg-blue-700 text-white text-[10px] font-bold py-2 rounded-lg flex items-center justify-center gap-1.5 transition-colors shadow-sm shadow-blue-100"
                  >
                    <Sparkles className="w-3 h-3" />
                    SOLUCIONAR
                  </button>
                  <button
                    onClick={(e) => { e.stopPropagation(); onComplete(comment); }}
                    className="px-3 bg-white hover:bg-neutral-50 text-neutral-600 text-[10px] font-bold py-2 rounded-lg transition-colors border border-neutral-200 shadow-sm"
                  >
                    LISTO
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </motion.div>
  );
};

interface SidebarProps {
  comments: Comment[];
  selectedId: string | null;
  onSelect: (comment: Comment) => void;
  onSolve: (comment: Comment) => void;
  onComplete: (comment: Comment) => void;
  autoResolvedIds?: Set<string>;
}

const CommentSidebar: React.FC<SidebarProps> = ({ comments, selectedId, onSelect, onSolve, onComplete, autoResolvedIds }) => {
  // Ahora el sidebar se usará de forma flotante o se integrará en el layout
  return (
    <div className="flex flex-col gap-4">
      {comments.map(comment => (
        <CommentCard
          key={comment.id}
          comment={comment}
          isSelected={selectedId === comment.id}
          onSelect={onSelect}
          onSolve={onSolve}
          onComplete={onComplete}
          isAutoResolved={autoResolvedIds?.has(comment.id) ?? false}
        />
      ))}
    </div>
  );
};

export default CommentSidebar;
