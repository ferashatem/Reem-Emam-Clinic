import { Component, type ErrorInfo, type ReactNode } from 'react'

/**
 * One broken screen must not take the whole desk down with a white page. A
 * failed chunk almost always means a new version was deployed while this tab
 * was open, and a reload is all it needs.
 */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('ErrorBoundary:', error, info.componentStack)
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    const stale = /dynamically imported module|Importing a module script|Loading chunk/i.test(error.message)
    return (
      <div dir="rtl" className="min-h-screen flex flex-col items-center justify-center text-center p-6 gap-3" style={{ backgroundColor: '#FDF6F0' }}>
        <h1 className="text-lg font-bold" style={{ color: '#8B3A52' }}>
          {stale ? 'في نسخة جديدة من السيستم' : 'حصلت مشكلة في الشاشة دي'}
        </h1>
        <p className="text-sm text-gray-500 max-w-sm">
          {stale ? 'حدّثي الصفحة عشان تكمّلي.' : 'البيانات اللي اتحفظت سليمة. حدّثي الصفحة وحاولي تاني.'}
        </p>
        <button
          onClick={() => window.location.reload()}
          className="px-5 py-2.5 rounded-xl text-white text-sm font-medium"
          style={{ backgroundColor: '#8B3A52' }}
        >
          تحديث الصفحة
        </button>
      </div>
    )
  }
}
