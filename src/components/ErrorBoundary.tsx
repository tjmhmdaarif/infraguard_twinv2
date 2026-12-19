import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  sectionName: string;
  children: React.ReactNode;
  compact?: boolean;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected rendering error.',
    };
  }

  componentDidCatch(error: Error) {
    console.error(`[InfraGuard:${this.props.sectionName}]`, error);
  }

  handleRecover = () => {
    this.setState({ hasError: false, message: '' });
    this.props.onReset?.();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        className={`rounded-xl border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-slate-900 flex flex-col items-center justify-center text-center gap-3 ${
          this.props.compact ? 'p-4 min-h-[220px]' : 'p-6 sm:p-8 min-h-[300px]'
        }`}
      >
        <div className="w-10 h-10 rounded-full bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800/70 flex items-center justify-center text-rose-600 dark:text-rose-400">
          <AlertTriangle className="w-5 h-5" />
        </div>
        <div className="space-y-1 max-w-md">
          <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100">
            {this.props.sectionName} Paused for Recovery
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-400 break-words">
            {this.state.message || 'A transient rendering or graphics context interruption occurred.'}
          </p>
        </div>
        <button
          type="button"
          onClick={this.handleRecover}
          className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[40px] rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold transition-colors cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Recover {this.props.sectionName}</span>
        </button>
      </div>
    );
  }
}
