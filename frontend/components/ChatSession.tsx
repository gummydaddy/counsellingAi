import React, { useState, useEffect, useCallback, useRef } from 'react';
import { AnalysisResult, SessionType, Answer, ChatContext } from '../types.ts';
import { sendUnifiedChat, getDefaultContext, getContextConfig, CHAT_CONTEXTS } from '../services/unifiedChatService.ts';
import { chatMemoryService, ChatMessage } from '../services/chatMemoryService.ts';
import { sessionService } from '../services/session.service.ts';
import { authService } from '../services/auth.service.ts';
import ChatContextSelector from './ChatContextSelector.tsx';

interface ExtendedChatMessage extends ChatMessage {
  context?: ChatContext;
  sources?: string[];
}

interface Props {
  result: AnalysisResult;
  answers: Answer[];
  sessionType: SessionType;
  sessionId?: string;
}

const ChatSession: React.FC<Props> = ({ result, answers, sessionType, sessionId }) => {
  const [messages, setMessages] = useState<ExtendedChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [chatInitialized, setChatInitialized] = useState(false);
  const [memoryStats, setMemoryStats] = useState({ messageCount: 0, tokenCount: 0, hasSummary: false });
  const [selectedContext, setSelectedContext] = useState<ChatContext>('general');
  const [showContextInfo, setShowContextInfo] = useState(false);
  const currentUser = authService.getCurrentUser();
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const userScrolledUpRef = useRef(false);
  const isFirstRender = useRef(true);

  const hasSession = !!sessionId;
  const hasResult = !!result;

  useEffect(() => {
    if (sessionId && currentUser) {
      initializeChat();
      loadMemoryStats();
    }
  }, [sessionId, currentUser, result, answers, sessionType]);

  useEffect(() => {
    if (!chatInitialized && currentUser && sessionId) {
      const defaultCtx = getDefaultContext(hasSession, sessionType);
      setSelectedContext(defaultCtx);
    }
  }, [chatInitialized, currentUser, sessionId, hasSession, sessionType]);

  const loadMemoryStats = () => {
    if (sessionId && currentUser) {
      const stats = chatMemoryService.getMemoryStats(currentUser.id, sessionId);
      setMemoryStats(stats);
    }
  };

  const initializeChat = () => {
    if (!sessionId || !currentUser) return;

    const memory = chatMemoryService.getOrCreateMemory(
      currentUser.id, 
      sessionId, 
      sessionType, 
      result
    );

    const history = chatMemoryService.getChatHistory(currentUser.id, sessionId);
    
    if (history.length > 0) {
      setMessages(history as ExtendedChatMessage[]);
    } else {
      const greeting = getInitialGreeting();
      const greetingMsg: ExtendedChatMessage = {
        id: `msg-${Date.now()}-init`,
        role: 'assistant',
        content: greeting,
        timestamp: Date.now(),
        tokens: Math.ceil(greeting.length / 4),
        context: 'general',
        sources: [],
      };
      setMessages([greetingMsg]);
      chatMemoryService.addMessage(currentUser.id, sessionId, {
        role: 'assistant',
        content: greeting,
        timestamp: Date.now(),
      });
    }
    setChatInitialized(true);
    loadMemoryStats();
  };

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

  const getInitialGreeting = () => {
    const archetype = result.archetype || 'Explorer';
    const sessionTypeLabels: Record<SessionType, string> = {
      school: 'academic',
      medical: 'health',
      psychological: 'mental wellbeing',
      career: 'career development',
      relationship: 'relationship dynamics'
    };
    
    const typeLabel = sessionTypeLabels[sessionType] || 'personal growth';
    
    return `Hello! I'm your counseling companion. I've reviewed your ${typeLabel} session results and see you're identified as a ${archetype}. How can I help you better understand your results or explore any questions you have about your ${typeLabel} journey? You can also switch contexts using the dropdown below.`;
  };

  const handleSend = useCallback(async () => {
    if (!input.trim() || isLoading || !sessionId || !currentUser) return;

    const userMessage = input;
    setInput('');
    setIsLoading(true);
    textareaRef.current?.focus();

    const userMsg: ExtendedChatMessage = {
      id: `msg-${Date.now()}-user`,
      role: 'user',
      content: userMessage,
      timestamp: Date.now(),
      tokens: Math.ceil(userMessage.length / 4),
      context: selectedContext,
      sources: [],
    };
    setMessages(prev => [...prev, userMsg]);

    chatMemoryService.addMessage(currentUser.id, sessionId, {
      role: 'user',
      content: userMessage,
      timestamp: Date.now(),
    });

    try {
      const response = await sendUnifiedChat({
        userId: currentUser.id,
        sessionId,
        context: selectedContext,
        message: userMessage,
        result,
        answers,
        sessionType,
      });

      const assistantMsg: ExtendedChatMessage = {
        id: `msg-${Date.now()}-assistant`,
        role: 'assistant',
        content: response.response,
        timestamp: Date.now(),
        tokens: Math.ceil(response.response.length / 4),
        context: response.contextUsed,
        sources: response.sources,
      };
      setMessages(prev => [...prev, assistantMsg]);

      chatMemoryService.addMessage(currentUser.id, sessionId, {
        role: 'assistant',
        content: response.response,
        timestamp: Date.now(),
      });

      loadMemoryStats();
    } catch (error) {
      console.error('Chat error:', error);
      const errorMsg = "I apologize, but I'm having trouble processing your question right now. Please try again in a moment.";
      const errorMsgObj: ExtendedChatMessage = {
        id: `msg-${Date.now()}-error`,
        role: 'assistant',
        content: errorMsg,
        timestamp: Date.now(),
        tokens: Math.ceil(errorMsg.length / 4),
        context: selectedContext,
        sources: [],
      };
      setMessages(prev => [...prev, errorMsgObj]);
      chatMemoryService.addMessage(currentUser.id, sessionId, {
        role: 'assistant',
        content: errorMsg,
        timestamp: Date.now(),
      });
    } finally {
      setIsLoading(false);
    }
  }, [input, isLoading, sessionId, currentUser, result, sessionType, answers, selectedContext]);

  const handleNewChat = () => {
    if (sessionId && currentUser) {
      chatMemoryService.clearMemory(currentUser.id, sessionId);
      initializeChat();
    }
  };

  const handleContextChange = (context: ChatContext) => {
    setSelectedContext(context);
    setShowContextInfo(true);
    setTimeout(() => setShowContextInfo(false), 3000);
  };

  const selectedConfig = getContextConfig(selectedContext);

  if (!chatInitialized) {
    return <div className="text-center py-8">Initializing chat...</div>;
  }

  return (
    <div className="border-t border-slate-200 mt-12 pt-10">
      <div className="space-y-6">
        {/* Chat Header */}
        <div className="flex items-center justify-between border-b pb-4">
          <div className="flex items-center space-x-3">
            <div className="w-8 h-8 bg-brand-600 rounded-full flex items-center justify-center text-white text-sm font-bold">
              {selectedConfig?.icon || '💬'}
            </div>
            <div>
              <h3 className="text-lg font-semibold text-slate-900">Counseling Companion Chat</h3>
              <p className="text-sm text-slate-500">Ask questions about your results • {memoryStats.messageCount} messages • ~${memoryStats.tokenCount} tokens</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {memoryStats.hasSummary && (
              <span className="px-2 py-1 bg-emerald-100 text-emerald-700 text-xs font-medium rounded-full">
                Memory Optimized
              </span>
            )}
            <ChatContextSelector
              selectedContext={selectedContext}
              onContextChange={handleContextChange}
              hasSession={hasSession}
              hasResult={hasResult}
              sessionType={sessionType}
            />
            <button 
              onClick={handleNewChat}
              className="text-sm text-brand-600 hover:text-brand-700"
            >
              New Chat
            </button>
          </div>
        </div>

        {/* Context Info Bar */}
        {selectedConfig && showContextInfo && (
          <div className="px-4 py-2 bg-brand-50 border border-brand-100 rounded-xl flex items-center gap-2 text-sm animate-slide-down">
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

        {/* Chat Messages */}
        <div 
          ref={messagesContainerRef}
          onScroll={handleScroll}
          className="h-96 overflow-y-auto pr-2 mb-4 space-y-4"
        >
          {messages.map((msg, index) => (
            <div key={msg.id || index} className={`max-w-[85%] ${msg.role === 'user' ? 'ml-auto' : 'mr-auto'} animate-fade-in`}>
              <div className={`${msg.role === 'user' ? 'bg-brand-600 text-white' : 'bg-white border border-slate-200'} rounded-xl p-3 py-2 max-w-xs`}>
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
                <span className="block text-xs text-slate-400 mt-1">{new Date(msg.timestamp).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}</span>
              </div>
            </div>
          ))}
          {isLoading && (
            <div className="flex items-center justify-center py-4">
              <div className="w-4 h-4 border-2 border-brand-600 border-t-transparent rounded-full animate-spin"></div>
              <span className="ml-2 text-sm text-slate-500">Thinking...</span>
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Chat Input */}
        <div className="flex space-x-3">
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
            placeholder="Ask about your results, traits, or next steps..."
            className="flex-1 min-h-[44px] rounded-xl border border-slate-200 px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-brand-600 resize-none"
            rows={1}
            disabled={isLoading}
          />
          <button
            onClick={handleSend}
            disabled={!input.trim() || isLoading}
            className="px-5 py-3 rounded-xl bg-brand-600 text-white text-sm font-semibold hover:bg-brand-700 transition-colors disabled:opacity-50 flex-shrink-0"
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
      </div>
    </div>
  );
};

export default ChatSession;