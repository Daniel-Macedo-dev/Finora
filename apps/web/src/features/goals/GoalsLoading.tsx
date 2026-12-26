/**
 * The wall before the goals arrive: the line above it and one row of panels
 * with the same four blocks and the same edges, so that nothing jumps.
 */
export default function GoalsLoading() {
  return (
    <div role="status" aria-live="polite">
      <span className="visually-hidden">Carregando…</span>
      <div aria-hidden="true">
        <div className="goal-bar">
          <span className="skeleton goal-skeleton-summary" />
        </div>
        <ul className="goal-list">
          {Array.from({ length: 4 }, (_, index) => (
            // Open, as most goals are: without it the panel takes the narrow
            // gauge of the finished ones.
            <li key={index} className="goal-panel" data-state="open">
              <div className="goal-date">
                <span className="skeleton goal-skeleton-line" />
              </div>
              <div className="goal-head">
                <span className="skeleton goal-skeleton-name" />
              </div>
              <div className="goal-body">
                <div className="skeleton goal-skeleton-track" />
                <div className="goal-figures">
                  <span className="skeleton goal-skeleton-percent" />
                  <span className="skeleton goal-skeleton-line" />
                  <span className="skeleton goal-skeleton-line" />
                  <span className="skeleton goal-skeleton-percent" />
                </div>
              </div>
              <div className="goal-foot">
                <span className="skeleton goal-skeleton-action" />
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
