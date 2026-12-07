import React, { useState, useEffect, useCallback, useRef } from 'react';
import { ChatContext, AnalysisResult, Answer, SessionType } from '../types.ts';
import { sendUnifiedChat, getDefaultContext, getContextConfig, CHAT_CONTEXTS } from '../services/unifiedChatService.ts';
import { chatMemoryService, ChatMessage, ChatMemory } from '../services/chatMemoryService.ts';
import { authService } from '../services/auth.service.ts';
import { sessionService } from '../services/session.service.ts';
import ChatContextSelector from './ChatContextSelector.tsx';

interface GeneralChatMessage extends ChatMessage {
  context?: ChatContext;
  sources?: string[];
}

interface Props {
  sessionId?: string;
  userId?: string;
  sessionType?: SessionType;
  result?: AnalysisResult;
  answers?: Answer[];
  onClose?: () => void;
  isSidebar?: boolean;
}

const GENERAL_CHAT_KEY = 'mindpath_general_chat_';

function getGeneralChatKey(userId: string): string {
  return `${GENERAL_CHAT_KEY}${userId}`;
}

function getGeneralMemory(userId: string): ChatMemory | null {
  const key = getGeneralChatKey(userId);
  try {
    const stored = localStorage.getItem(key);
    if (stored) return JSON.parse(stored);
  } catch {
    return null;
  }
  return null;
}

function saveGeneralMemory(userId: string, memory: ChatMemory): void {
  const key = getGeneralChatKey(userId);
  localStorage.setItem(key, JSON.stringify(memory));
}

function addGeneralMessage(userId: string, message: Omit<GeneralChatMessage, 'id' | 'tokens'>): GeneralChatMessage {
  let memory = getGeneralMemory(userId);
  
  if (!memory) {
    memory = {
      sessionId: 'general',
      userId,
      sessionType: 'school',
      messages: [],
      summary: '',
      keyTopics: [],
      totalTokens: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }
  
  const tokens = Math.ceil(message.content.length / 4);
  const newMessage: GeneralChatMessage = {
    ...message,
    id: `msg-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
    tokens,
  };
  
  memory.messages.push(newMessage);
  memory.totalTokens += tokens;
  memory.updatedAt = new Date().toISOString();
  
  if (memory.totalTokens > 2000) {
    const messagesToSummarize = memory.messages.slice(0, -10);
    const recentMessages = memory.messages.slice(-10);
    
    if (messagesToSummarize.length > 0) {
      const conversationText = messagesToSummarize.map(m => `${m.role}: ${m.content}`).join('\n');
      memory.summary = `Previous conversation summary: ${conversationText.slice(0, 500)}...`;
      memory.messages = recentMessages;
      memory.totalTokens = recentMessages.reduce((sum, m) => sum + (m.tokens || 0), 0) + Math.ceil(memory.summary.length / 4);
    }
  }
  
  saveGeneralMemory(userId, memory);
  return newMessage;
}

function getGeneralHistory(userId: string): GeneralChatMessage[] {
  const memory = getGeneralMemory(userId);
  return memory?.messages || [];
}

function clearGeneralMemory(userId: string): void {
  const key = getGeneralChatKey(userId);
  localStorage.removeItem(key);
}

const GeneralChat: React.FC<Props> = ({
  sessionId,
  userId,
  sessionType,
  result,
  answers,
  onClose,
  isSidebar = false,
}) => {
  const currentUser = authService.getCurrentUser();
  const effectiveUserId = userId || currentUser?.id;
  
  const [messages, setMessages] = useState<GeneralChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [selectedContext, setSelectedContext] = useState<ChatContext>('general');
  const [chatInitialized, setChatInitialized] = useState(false);
  const [showContextInfo, setShowContextInfo] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const userScrolledUpRef = useRef(false);
  const isFirstRender = useRef(true);

  const hasSession = !!sessionId;
  const hasResult = !!result;

  useEffect(() => {
    if (effectiveUserId) {
      initializeChat();
    }
  }, [effectiveUserId, sessionId, result, sessionType]);

  useEffect(() => {
    if (!chatInitialized && effectiveUserId) {
      const defaultCtx = getDefaultContext(hasSession, sessionType);
      setSelectedContext(defaultCtx);
    }
  }, [chatInitialized, effectiveUserId, hasSession, sessionType]);

  const scrollToBottom = () => {
    if (messagesContainerRef.current) {
      messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
    }
  };

  // Track user scroll position
  const handleScroll = useCallback(() => {
    if (!messagesContainerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = messagesContainerRef.current;
    const isNearBottom = scrollHeight - scrollTop - clientHeight < 100;
    userScrolledUpRef.current = !isNearBottom;
  }, []);

  // Only auto-scroll when new messages arrive AND user is near bottom
  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      // Initial load - scroll to bottom once
      scrollToBottom();
      return;
    }
    
    // Only scroll if user hasn't scrolled up to read history
    if (!userScrolledUpRef.current) {
      scrollToBottom();
    }
  }, [messages]);

  const initializeChat = () => {
    if (!effectiveUserId) return;
    
    const history = getGeneralHistory(effectiveUserId);
    
    if (history.length > 0) {
      setMessages(history);
    } else {
      const greeting = getInitialGreeting();
      const greetingMsg: GeneralChatMessage = {
        id: `msg-${Date.now()}-init`,
        role: 'assistant',
        content: greeting,
        timestamp: Date.now(),
        tokens: Math.ceil(greeting.length / 4),
        context: 'general',
        sources: [],
      };
      setMessages([greetingMsg]);
      addGeneralMessage(effectiveUserId, {
        role: 'assistant',
        content: greeting,
        timestamp: Date.now(),
        context: 'general',
        sources: [],
      });
    }
    setChatInitialized(true);
  };

  const getInitialGreeting = () => {
    if (sessionType) {
      const typeLabels: Record<SessionType, string> = {
        school: 'academic',
        medical: 'health',
        psychological: 'mental wellbeing',
        career: 'career development',
        relationship: 'relationship dynamics',
      };
      const typeLabel = typeLabels[sessionType] || 'personal growth';
      return `Hello! I'm your counseling companion. I see you're interested in ${typeLabel} counseling. How can I help you today? You can ask me anything, or choose a specific context from the dropdown below.`;
    }
    
    return `Welcome to MindPath AI! I'm your counseling companion. You can chat with me about anything on your mind - whether it's general counseling questions, exploring specific domains like career, relationships, or mental health, or diving into patterns across your sessions. Choose a context from the dropdown to get started!`;
  };

  const handleSend = useCallback(async () => {
    if (!input.trim() || isLoading || !effectiveUserId) return;

    const userMessage = input;
    setInput('');
    setIsLoading(true);
    textareaRef.current?.focus();

    const userMsg: GeneralChatMessage = {
      id: `msg-${Date.now()}-user`,
      role: 'user',
      content: userMessage,
      timestamp: Date.now(),
      tokens: Math.ceil(userMessage.length / 4),
      context: selectedContext,
      sources: [],
    };
    setMessages(prev => [...prev, userMsg]);
    addGeneralMessage(effectiveUserId, userMsg);

    try {
      const response = await sendUnifiedChat({
        userId: effectiveUserId,
        sessionId,
        context: selectedContext,
        message: userMessage,
        result,
        answers,
        sessionType,
      });

      const assistantMsg: GeneralChatMessage = {
        id: `msg-${Date.now()}-assistant`,
        role: 'assistant',
        content: response.response,
        timestamp: Date.now(),
        tokens: Math.ceil(response.response.length / 4),
        context: response.contextUsed,
        sources: response.sources,
      };
      setMessages(prev => [...prev, assistantMsg]);
      addGeneralMessage(effectiveUserId, assistantMsg);
    } catch (error) {
      console.error('Chat error:', error);
      const errorMsg = "I apologize, but I'm having trouble processing your question right now. Please try again in a moment.";
      const errorMsgObj: GeneralChatMessage = {
        id: `msg-${Date.now()}-error`,
        role: 'assistant',
        content: errorMsg,
        timestamp: Date.now(),
        tokens: Math.ceil(errorMsg.length / 4),
        context: selectedContext,
        sources: [],
      };
      setMessages(prev => [...prev, errorMsgObj]);
      addGeneralMessage(effectiveUserId, errorMsgObj);
    } finally {
      setIsLoading(false);
    }
  }, [input, isLoading, effectiveUserId, sessionId, selectedContext, result, answers, sessionType]);

  const handleNewChat = () => {
    if (effectiveUserId) {
      clearGeneralMemory(effectiveUserId);
      initializeChat();
    }
  };

  const handleContextChange = (context: ChatContext) => {
    setSelectedContext(context);
  };

  const selectedConfig = getContextConfig(selectedContext);

  if (!chatInitialized) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <div className="w-8 h-8 border-4 border-brand-600 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p className="text-slate-500">Initializing chat...</p>
        </div>
      </div>
    );
  }

  const containerClass = isSidebar 
    ? 'flex flex-col h-full w-full max-w-md bg-white border-l border-slate-200' 
    : 'flex flex-col h-[600px] w-full max-w-3xl mx-auto bg-white rounded-2xl shadow-xl border border-slate-200 overflow-hidden';

  return (
    <div className={containerClass}>
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-200 p-4 bg-slate-50 flex-shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-brand-600 rounded-xl flex items-center justify-center text-white text-xl">
            💬
          </div>
          <div>
            <h3 className="text-lg font-semibold text-slate-900">MindPath AI Chat</h3>
            <p className="text-xs text-slate-500">
              {sessionType ? `Session: ${sessionType.charAt(0).toUpperCase() + sessionType.slice(1)}` : 'General Counseling'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <ChatContextSelector
            selectedContext={selectedContext}
            onContextChange={handleContextChange}
            hasSession={hasSession}
            hasResult={hasResult}
            sessionType={sessionType}
          />
          {onClose && (
            <button
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-slate-600 transition-colors"
              aria-label="Close chat"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {/* Context Info Bar */}
      {selectedConfig && showContextInfo && (
        <div className="px-4 py-2 bg-brand-50 border-b border-brand-100 flex items-center gap-2 text-sm">
          <span className="text-lg">{selectedConfig.icon}</span>
          <span className="font-medium text-brand-800">{selectedConfig.label}</span>
          <span className="text-brand-600">•</span>
          <span className="text-brand-700">{selectedConfig.description}</span>
          <button
            onClick={() => setShowContextInfo(false)}
            className="ml-auto text-brand-500 hover:text-brand-700 text-xs"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Messages */}
      <div 
        ref={messagesContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto p-4 space-y-4" 
        role="log" 
        aria-live="polite"
      >
        {messages.map((msg, index) => (
          <div key={msg.id || index} className={`max-w-[85%] ${msg.role === 'user' ? 'ml-auto' : 'mr-auto'} animate-fade-in`}>
            <div className={`${msg.role === 'user' ? 'bg-brand-600 text-white' : 'bg-white border border-slate-200'} rounded-2xl p-3 py-2 max-w-xs`}>
              <div className="flex items-start gap-2">
                <div className="flex-1 min-w-0">
                  <p className="text-sm leading-relaxed whitespace-pre-wrap">{msg.content}</p>
                  
                  {(msg.sources && msg.sources.length > 0) && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {msg.sources.map((source, i) => (
                        <span key={i} className="px-1.5 py-0.5 text-[10px] font-medium bg-slate-100 text-slate-600 rounded">
                          {source}
                        </span>
                      ))}
                    </div>
                  )}
                  
                  {msg.context && msg.context !== 'general' && (
                    <div className="mt-1 flex items-center gap-1">
                      <span className="text-lg" role="img" aria-hidden="true">{getContextConfig(msg.context)?.icon}</span>
                      <span className="text-xs text-slate-400 capitalize">{msg.context.replace('_', ' ')}</span>
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center justify-end gap-2 mt-1">
                <span className="text-xs text-slate-400">{new Date(msg.timestamp).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}</span>
              </div>
            </div>
          </div>
        ))}
        {isLoading && (
          <div className="flex items-center justify-center py-4">
            <div className="w-6 h-6 border-2 border-brand-600 border-t-transparent rounded-full animate-spin"></div>
            <span className="ml-2 text-sm text-slate-500">Thinking...</span>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div className="border-t border-slate-200 p-4 bg-slate-50 flex-shrink-0">
        <div className="flex space-x-2">
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder="Ask about counseling, your sessions, or explore a specific domain..."
            className="flex-1 min-h-[44px] max-h-32 rounded-xl border border-slate-200 px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-brand-600 resize-none bg-white"
            rows={1}
            disabled={isLoading}
          />
          <button
            onClick={handleSend}
            disabled={!input.trim() || isLoading}
            className="px-5 py-3 rounded-xl bg-brand-600 text-white text-sm font-semibold hover:bg-brand-700 transition-colors disabled:opacity-50 flex-shrink-0 self-end"
          >
            {isLoading ? (
              <>
                <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin mr-2"></span>
                Sending...
              </>
            ) : (
              <span>Send</span>
            )}
          </button>
        </div>
        <div className="flex items-center justify-between mt-2">
          <button
            onClick={handleNewChat}
            className="text-xs text-brand-600 hover:text-brand-700 font-medium"
          >
            New Chat
          </button>
          <button
            onClick={() => setShowContextInfo(!showContextInfo)}
            className="text-xs text-slate-500 hover:text-slate-700 font-medium"
          >
            {showContextInfo ? 'Hide Context Info' : 'Show Context Info'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default GeneralChat;