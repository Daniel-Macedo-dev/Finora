import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Plus } from 'lucide-react'
import Dialog from '../../components/Dialog'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState } from '../../components/states'
import useFocusAfterDelete from '../../components/useFocusAfterDelete'
import CardsList from './cards-list/CardsList'
import { CardTilesLoading } from './CreditCardLoading'
import CreditCardForm from './CreditCardForm'
import { useCreateCreditCard, useCreditCards } from './api'
import type { CreditCardRequest } from './types'
import './credit-cards.css'
import './card-pages.css'

export default function CreditCardsPage() {
  const [formOpen, setFormOpen] = useState(false)
  const cards = useCreditCards()
  const createMutation = useCreateCreditCard()
  // Deleting a card happens on its own page, which then lands here. The list
  // has no heading of its own: its labelled region stands for it.
  const location = useLocation()
  const navigate = useNavigate()
  const arrivedByDelete =
    (location.state as { focusAfterDelete?: boolean } | null)?.focusAfterDelete === true
  const { headingRef, emptyActionRef } = useFocusAfterDelete<HTMLElement>(
    cards.isFetching,
    arrivedByDelete,
    cards.isError,
  )
  // The hook has taken the request: history must not repeat it on Back or reload.
  useEffect(() => {
    if (arrivedByDelete) navigate(location, { replace: true, state: null })
  }, [arrivedByDelete, location, navigate])

  function openCreate() {
    createMutation.reset()
    setFormOpen(true)
  }

  function handleSubmit(request: CreditCardRequest) {
    createMutation.mutate(request, { onSuccess: () => setFormOpen(false) })
  }

  return (
    <>
      <PageHeader
        title="Cartões"
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            <Plus size={16} aria-hidden="true" />
            Adicionar cartão
          </button>
        }
      />

      {cards.isPending ? (
        <CardTilesLoading />
      ) : cards.isError ? (
        <ErrorState error={cards.error} onRetry={() => cards.refetch()} />
      ) : cards.data && cards.data.length === 0 ? (
        <EmptyState
          title="Nenhum cartão cadastrado"
          description="Cadastre um cartão para acompanhar faturas, parcelas e limite disponível."
          action={
            <span ref={emptyActionRef}>
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                <Plus size={16} aria-hidden="true" />
                Adicionar cartão
              </button>
            </span>
          }
        />
      ) : cards.data ? (
        <CardsList ref={headingRef} cards={cards.data} />
      ) : null}

      <Dialog open={formOpen} title="Novo cartão" onClose={() => setFormOpen(false)} wide>
        <CreditCardForm
          busy={createMutation.isPending}
          submitError={createMutation.error}
          onSubmit={handleSubmit}
          onCancel={() => setFormOpen(false)}
        />
      </Dialog>
    </>
  )
}
