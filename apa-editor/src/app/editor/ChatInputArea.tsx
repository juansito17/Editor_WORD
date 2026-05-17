import React from 'react';
import { Send, Square, Wand2, Loader2 } from 'lucide-react';

export interface ChatInputAreaHandle {
  setValue: (value: string) => void;
}

interface ChatInputAreaProps {
  onSubmit: (message: string) => void;
  onPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  onValueChange: (value: string) => void;
  isChatting: boolean;
  placeholder: string;
  hasAttachment: boolean;
  onStop: () => void;
  onEnhancePrompt?: (currentValue: string) => Promise<string>;
  variant?: 'default' | 'embedded';
}

export const ChatInputArea = React.memo(
  React.forwardRef<ChatInputAreaHandle, ChatInputAreaProps>(function ChatInputArea(
    { onSubmit, onPaste, onValueChange, isChatting, placeholder, hasAttachment, onStop, onEnhancePrompt, variant = 'default' },
    ref,
  ) {
    const [value, setValue] = React.useState('');
    const [isEnhancing, setIsEnhancing] = React.useState(false);

    React.useImperativeHandle(ref, () => ({ setValue }), []);

    const handleEnhance = async () => {
      if (!value.trim() || !onEnhancePrompt) return;
      setIsEnhancing(true);
      try {
        const enhanced = await onEnhancePrompt(value);
        if (enhanced) {
          setValue(enhanced);
          onValueChange(enhanced);
        }
      } catch (err) {
        console.error("Error enhancing prompt:", err);
      } finally {
        setIsEnhancing(false);
      }
    };

    const submit = () => {
      if (!value.trim() && !hasAttachment) return;
      onSubmit(value);
      setValue('');
    };

    return (
      <>
        <textarea
          value={value}
          onChange={e => {
            setValue(e.target.value);
            onValueChange(e.target.value);
          }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          onPaste={onPaste}
          placeholder={placeholder}
          rows={2}
          className={variant === 'embedded'
            ? 'flex-1 min-h-20 bg-transparent px-0 pb-7 pt-1 text-sm font-medium resize-none outline-none placeholder:text-neutral-500'
            : 'flex-1 pl-4 pr-24 py-3 bg-neutral-100 border-none rounded-xl text-sm focus:ring-2 focus:ring-blue-500 transition-all font-medium resize-none'
          }
        />
        {isChatting ? (
          <button
            type="button"
            title="Detener generación"
            onClick={onStop}
            className={variant === 'embedded'
              ? 'absolute right-1 bottom-0.5 p-1.5 text-red-500 hover:text-red-600 hover:bg-red-50 rounded-md transition-all'
              : 'absolute right-2 top-2 p-2 text-red-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-all'
            }
          >
            <Square className="w-4 h-4 fill-current" />
          </button>
        ) : (
          <div className={variant === 'embedded'
            ? 'absolute right-1 bottom-0.5 flex items-center gap-0.5'
            : 'absolute right-2 top-2 flex items-center gap-1'
          }>
            {onEnhancePrompt && (
              <button
                type="button"
                onClick={handleEnhance}
                disabled={!value.trim() || isEnhancing || isChatting}
                title="Mejorar prompt con IA"
                className={variant === 'embedded'
                  ? 'p-1.5 text-purple-500 hover:bg-white/70 rounded-md transition-all disabled:opacity-30 disabled:hover:bg-transparent'
                  : 'p-2 text-purple-500 hover:bg-purple-50 rounded-lg transition-all disabled:opacity-30 disabled:hover:bg-transparent'
                }
              >
                {isEnhancing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
              </button>
            )}
            <button
              type="button"
              onClick={submit}
              disabled={(!value.trim() && !hasAttachment) || isChatting || isEnhancing}
              className={variant === 'embedded'
                ? 'p-1.5 text-blue-600 hover:bg-white/70 rounded-md transition-all disabled:opacity-30 disabled:hover:bg-transparent'
                : 'p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition-all disabled:opacity-30 disabled:hover:bg-transparent'
              }
            >
              <Send className="w-4 h-4" />
            </button>
          </div>
        )}
      </>
    );
  }),
);
