
export type SessionType = 'school' | 'medical' | 'psychological' | 'career' | 'relationship';

export type ChatContext = 'general' | 'knowledge_base' | 'medical' | 'psychological' | 'career' | 'relationship' | 'school' | 'cross_session';

export interface ChatContextConfig {
  id: ChatContext;
  label: string;
  description: string;
  icon: string;
  requiresSession: boolean;
  requiresResult: boolean;
  sessionType?: SessionType;
}

export const CHAT_CONTEXTS: ChatContextConfig[] = [
  { id: 'general', label: 'General Counseling', description: 'Open conversation, no session context', icon: '💬', requiresSession: false, requiresResult: false },
  { id: 'knowledge_base', label: 'Knowledge Base', description: 'Semantic search from clinical insights + your results', icon: '🧠', requiresSession: false, requiresResult: false },
  { id: 'medical', label: 'Medical', description: 'Diagnosis, precautions, medications', icon: '🩺', requiresSession: false, requiresResult: false, sessionType: 'medical' },
  { id: 'psychological', label: 'Psychological', description: 'Root causes, therapeutic focus, mental patterns', icon: '🧠', requiresSession: false, requiresResult: false, sessionType: 'psychological' },
  { id: 'career', label: 'Career', description: 'Strategic roadmap, action plans, career paths', icon: '💼', requiresSession: false, requiresResult: false, sessionType: 'career' },
  { id: 'relationship', label: 'Relationship', description: 'Interpersonal strategy, attachment, communication', icon: '❤️', requiresSession: false, requiresResult: false, sessionType: 'relationship' },
  { id: 'school', label: 'School', description: 'Academic roadmap, learning patterns, future planning', icon: '🎓', requiresSession: false, requiresResult: false, sessionType: 'school' },
  { id: 'cross_session', label: 'Cross-Session Patterns', description: 'Your historical patterns across all sessions', icon: '🔄', requiresSession: false, requiresResult: false },
];

export interface Question {
  id: number;
  text: string;
  category: string;
  isDynamic?: boolean;
}

export interface Answer {
  questionId: number;
  questionText: string;
  userResponse: string;
}

export interface MCQOption {
  value: string;
  label: string;
}

export interface MCQQuestion {
  id: number;
  text: string;
  options: MCQOption[];
  category: string;
}

export interface MCQAnswer {
  questionId: number;
  questionText: string;
  selectedOption: string;
}

export interface AnalysisResult {
  sessionType?: SessionType;
  archetype: string;
  archetypeDescription: string;
  riskAssessment: {
    level: 'Low' | 'Moderate' | 'High' | 'Critical';
    flags: string[];
    isConcern: boolean;
    detailedAnalysis: string;
  };
  traits: {
    empathy: number;
    logic: number;
    integrity: number;
    ambition: number;
    resilience: number;
    social_calibration: number;
  };
  careerPathSuggestions: Array<{
    title: string;
    description: string;
    strategicFit: string;
  }>;
  counselingAdvice: string;
  // New specialized fields
  professionalDiagnosis?: string;
  suggestedActionPlan?: string[];
  primaryPrecautions?: string[];
  suggestedMedicines?: string[]; // Specifically for medical context
  rootCauses?: string[]; // Specifically for psychological
  interpersonalStrategy?: string; // Specifically for relationship
}

export enum AppStep {
  WELCOME = 'WELCOME',
  SESSION_SELECTION = 'SESSION_SELECTION',
  NOTES_PROMPT = 'NOTES_PROMPT',
  NOTES_INPUT = 'NOTES_INPUT',
  MCQ_PHASE = 'MCQ_PHASE',
  GENERATING_PHASE1 = 'GENERATING_PHASE1',
  ASSESSMENT = 'ASSESSMENT',
  ANALYZING = 'ANALYZING',
  RESULTS = 'RESULTS',
  ERROR = 'ERROR'
}

export enum AssessmentPhase {
  INITIAL = 'INITIAL',
  GENERATING_RAPPORT = 'GENERATING_RAPPORT',
  RAPPORT = 'RAPPORT',
  GENERATING_DEEP_DIVE = 'GENERATING_DEEP_DIVE',
  DEEP_DIVE = 'DEEP_DIVE'
}

export type SessionStatus = 'in_progress' | 'completed' | 'error';

export interface SessionProgress {
  currentStep: AppStep;
  phase1Generated: boolean;
  mcqCompleted: boolean;
  assessmentCompleted: boolean;
  analysisCompleted: boolean;
  lastError: string | null;
  errorStep: AppStep | null;
  // Assessment progress tracking
  assessmentPhase: AssessmentPhase;
  currentQuestionIndex: number;
  assessmentQuestions: Question[];
}

export interface CounsellingSession {
  id: string;
  userId: string;
  sessionType: SessionType;
  title: string;
  createdAt: string;
  updatedAt: string;
  status: SessionStatus;
  progress: SessionProgress;
  counselorNotes: string | null;
  phase1Questions: Question[];
  mcqAnswers: MCQAnswer[];
  assessmentAnswers: Answer[];
  result: AnalysisResult | null;
}
