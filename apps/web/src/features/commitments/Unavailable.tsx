import { useConnection } from '../../offline/connection'

/**
 * Something never read, while the API is silent: said at once, in place of a
 * loading line that would not end.
 */
export default function Unavailable({
  message,
  onRetry,
}: {
  message: string
  onRetry: () => void
}) {
  const connection = useConnection()
  return (
    <div className="commitments-unavailable">
      <p className="panel-empty" role="status">
        {message}
      </p>
      <button
        type="button"
        className="btn btn-secondary btn-small"
        // Asking again only reads, so the offline copy keeps it enabled.
        data-offline-allowed="true"
        onClick={() => {
          connection.retry()
          onRetry()
        }}
      >
        Tentar novamente
      </button>
    </div>
  )
}
