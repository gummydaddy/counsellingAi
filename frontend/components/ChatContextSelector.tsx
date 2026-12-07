import React, { useState, useRef, useEffect } from 'react';
import { ChatContext, CHAT_CONTEXTS, ChatContextConfig } from '../types.ts';
import { getAvailableContexts, getContextConfig } from '../services/unifiedChatService.ts';

interface ChatContextSelectorProps {
  selectedContext: ChatContext;
  onContextChange: (context: ChatContext) => void;
  hasSession: boolean;
  hasResult: boolean;
  sessionType?: string;
  disabled?: boolean;
}

const ChatContextSelector: React.FC<ChatContextSelectorProps> = ({
  selectedContext,
  onContextChange,
  hasSession,
  hasResult,
  sessionType,
  disabled = false,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(true);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const availableContexts = getAvailableContexts(hasSession, hasResult, sessionType as any);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node) &&
          buttonRef.current && !buttonRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Calculate dropdown direction when opening
  useEffect(() => {
    if (isOpen && buttonRef.current && dropdownRef.current) {
      const buttonRect = buttonRef.current.getBoundingClientRect();
      const dropdownHeight = 380; // Approximate max height (max-h-64 = 256px + padding + border)
      const spaceBelow = window.innerHeight - buttonRect.bottom;
      const spaceAbove = buttonRect.top;
      
      // Open downward if there's more space below, or if not enough space above
      const shouldOpenUpward = spaceAbove > dropdownHeight && spaceAbove > spaceBelow;
      setOpenUpward(shouldOpenUpward);
    }
  }, [isOpen]);

  const handleSelect = (context: ChatContext) => {
    if (!disabled) {
      onContextChange(context);
      setIsOpen(false);
    }
  };

  const getTooltip = (config: ChatContextConfig): string => {
    if (config.requiresSession && !hasSession) {
      return `Requires an active session to use ${config.label}`;
    }
    if (config.requiresResult && !hasResult) {
      return `Requires a completed session with results to use ${config.label}`;
    }
    return config.description;
  };

  const isContextAvailable = (config: ChatContextConfig): boolean => {
    if (config.requiresSession && !hasSession) return false;
    if (config.requiresResult && !hasResult) return false;
    return true;
  };

  const selectedConfig = getContextConfig(selectedContext);

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        ref={buttonRef}
        onClick={() => !disabled && setIsOpen(!isOpen)}
        disabled={disabled}
        className={`flex items-center gap-2 px-3 py-2 rounded-xl border transition-all ${
          disabled 
            ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed' 
            : 'bg-white border-slate-200 text-slate-700 hover:border-brand-300 hover:bg-brand-50'
        }`}
        title={selectedConfig?.description}
        aria-label="Select chat context"
        aria-expanded={isOpen}
        aria-haspopup="listbox"
      >
        <span className="text-base" role="img" aria-hidden="true">{selectedConfig?.icon || '💬'}</span>
        <span className="text-sm font-medium hidden sm:inline">{selectedConfig?.label || 'Context'}</span>
        <svg className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {isOpen && (
        <div 
          className={`absolute ${openUpward ? 'bottom-full mb-2' : 'top-full mt-2'} left-0 right-0 bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden z-50 animate-slide-${openUpward ? 'up' : 'down'}`}
          style={{ maxHeight: '256px' }}
        >
          <div className="p-2 max-h-64 overflow-y-auto">
            {CHAT_CONTEXTS.map((config) => {
              const available = isContextAvailable(config);
              const isSelected = selectedContext === config.id;
              
              return (
                <button
                  key={config.id}
                  onClick={() => handleSelect(config.id)}
                  disabled={!available || disabled}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left transition-colors ${
                    isSelected
                      ? 'bg-brand-50 text-brand-700'
                      : available
                        ? 'text-slate-700 hover:bg-slate-50'
                        : 'text-slate-400 cursor-not-allowed'
                  }`}
                  title={getTooltip(config)}
                  role="option"
                  aria-selected={isSelected}
                >
                  <span className="text-lg" role="img" aria-hidden="true">{config.icon}</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{config.label}</p>
                    <p className="text-xs text-slate-500 truncate">{config.description}</p>
                  </div>
                  {isSelected && (
                    <svg className="w-5 h-5 text-brand-600 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                      <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                    </svg>
                  )}
                  {!available && !disabled && (
                    <span className="flex-shrink-0 px-2 py-0.5 text-[10px] font-medium bg-slate-100 text-slate-500 rounded-full">
                      Locked
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          
          <div className="border-t border-slate-100 p-2">
            <p className="text-xs text-slate-500 text-center px-2">
              Current: <span className="font-medium capitalize">{selectedConfig?.label || selectedContext}</span>
              {sessionType && <span className="ml-2 px-1.5 py-0.5 bg-brand-100 text-brand-700 text-[10px] font-bold rounded">Session: {sessionType}</span>}
            </p>
          </div>
        </div>
      )}
    </div>
  );
};

export default ChatContextSelector;