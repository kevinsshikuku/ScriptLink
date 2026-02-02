import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./global.css";
import "./styles.css";

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("[Render Error]", error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="error-fallback">
          <h1>Something went wrong</h1>
          <p>Open DevTools to see the error log.</p>
          <pre className="error-details">
            {this.state.error?.message || String(this.state.error)}
            {this.state.error?.stack ? `\n\n${this.state.error.stack}` : ""}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}

const root = createRoot(document.getElementById("root"));
root.render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
