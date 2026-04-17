import React from 'react';
import { Send, Square } from 'lucide-react';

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
}

export const ChatInputArea = React.memo(
  React.forwardRef<ChatInputAreaHandle, ChatInputAreaProps>(function ChatInputArea(
    { onSubmit, onPaste, onValueChange, isChatting, placeholder, hasAttachment, onStop },
    ref,
  ) {
    const [value, setValue] = React.useState('');

    React.useImperativeHandle(ref, () => ({ setValue }), []);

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
          className="flex-1 pl-4 pr-12 py-3 bg-neutral-100 border-none rounded-xl text-sm focus:ring-2 focus:ring-blue-500 transition-all font-medium resize-none"
        />
        {isChatting ? (
          <button
            type="button"
            title="Detener generación"
            onClick={onStop}
            className="absolute right-2 top-2 p-2 text-red-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-all"
          >
            <Square className="w-4 h-4 fill-current" />
          </button>
        ) : (
          <button
            type="button"
            onClick={submit}
            disabled={(!value.trim() && !hasAttachment) || isChatting}
            className="absolute right-2 top-2 p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition-all disabled:opacity-30"
          >
            <Send className="w-4 h-4" />
          </button>
        )}
      </>
    );
  }),
);
