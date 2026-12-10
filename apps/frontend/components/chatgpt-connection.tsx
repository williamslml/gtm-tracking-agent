'use client';

/** Usar la suscripción de ChatGPT de la persona en lugar de una API key (solo escritorio). */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '../lib/api-client';
import { Button } from './ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Skeleton } from './ui/skeleton';
import { errorMessage as message } from '../lib/error-message';

interface ChatGptStatus {
  connected: boolean;
  email: string | null;
}

const STATUS_KEY = ['chatgpt-status'];
/** Página de OpenAI sobre el acceso al uso del plan desde otras aplicaciones. */
const ACCESS_HELP_URL = 'https://developers.openai.com/siwc/request-client-id';

export function ChatGptConnection({ onSaved }: { onSaved?: () => void }) {
  const queryClient = useQueryClient();
  const [model, setModel] = useState('');
  // La autorización termina en el navegador: al volver a la ventana se consulta de nuevo.
  const status = useQuery({ queryKey: STATUS_KEY, queryFn: () => api.get<ChatGptStatus>('/chatgpt/status'), refetchOnWindowFocus: 'always' });
  const connected = status.data?.connected === true;
  const models = useQuery({
    queryKey: ['chatgpt-models'],
    queryFn: () => api.get<{ models: Array<{ id: string; name: string }> }>('/chatgpt/models'),
    enabled: connected,
  });

  const connect = useMutation({
    mutationFn: () => api.post<{ authorizationUrl: string }>('/chatgpt/connect'),
    onSuccess: ({ authorizationUrl }) => {
      window.open(authorizationUrl, '_blank', 'noopener');
      toast.info('Termina la autorización en el navegador y vuelve aquí.');
    },
    onError: (error) => toast.error(message(error, 'No se pudo iniciar la conexión con ChatGPT.')),
  });

  const use = useMutation({
    mutationFn: (selected: string) => api.post('/chatgpt/model', { model: selected }),
    onSuccess: () => {
      toast.success('El chat usará tu suscripción de ChatGPT.');
      void queryClient.invalidateQueries({ queryKey: ['model-config'] });
      onSaved?.();
    },
    onError: (error) => toast.error(message(error, 'No se pudo guardar el modelo.')),
  });

  const disconnect = useMutation({
    mutationFn: () => api.delete('/chatgpt/connection'),
    onSuccess: () => {
      setModel('');
      toast.success('ChatGPT se desconectó.');
      void queryClient.invalidateQueries({ queryKey: STATUS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['model-config'] });
    },
    onError: (error) => toast.error(message(error, 'No se pudo desconectar.')),
  });

  if (status.isLoading) return <Skeleton className="h-16 w-full" />;
  if (status.isError) {
    return (
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">No se pudo consultar la conexión con ChatGPT.</p>
        <Button type="button" size="sm" variant="outline" onClick={() => void status.refetch()}>
          Reintentar
        </Button>
      </div>
    );
  }

  const conditions = (
    <p className="text-xs leading-relaxed text-muted-foreground">
      Las respuestas consumen el límite de tu plan. Con ChatGPT Plus, el límite de cinco horas se comparte entre todas las
      aplicaciones conectadas. Tu acceso se guarda cifrado en este equipo y no se comparte con nadie.
    </p>
  );

  return (
    <div className="space-y-3">
      {!connected ? (
        <>
          <Button type="button" variant="outline" disabled={connect.isPending} onClick={() => connect.mutate()}>
            Continuar con ChatGPT
          </Button>
          <p className="text-sm text-muted-foreground">Usa tu suscripción de ChatGPT, sin API key.</p>
          {conditions}
          <p className="text-xs text-muted-foreground">
            ¿No te deja conectar? OpenAI puede no haber habilitado tu cuenta todavía.{' '}
            <a className="underline underline-offset-4" href={ACCESS_HELP_URL} target="_blank" rel="noreferrer">
              Ver cómo pedir acceso
            </a>
          </p>
        </>
      ) : (
        <>
          <p className="break-words text-sm text-muted-foreground">
            {status.data?.email ? `ChatGPT conectado con ${status.data.email}.` : 'ChatGPT conectado.'}
          </p>
          {models.isError ? (
            <Button type="button" size="sm" variant="outline" onClick={() => void models.refetch()}>
              Sincronizar modelos
            </Button>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Select value={model} onValueChange={setModel}>
                <SelectTrigger aria-label="Modelo de ChatGPT" className="w-60">
                  <SelectValue placeholder={models.isLoading ? 'Cargando modelos…' : 'Elige un modelo'} />
                </SelectTrigger>
                <SelectContent>
                  {models.data?.models.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button type="button" size="sm" disabled={!model || use.isPending} onClick={() => use.mutate(model)}>
                Usar este modelo
              </Button>
            </div>
          )}
          {conditions}
          <Button type="button" size="sm" variant="ghost" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>
            Desconectar ChatGPT
          </Button>
        </>
      )}
    </div>
  );
}
