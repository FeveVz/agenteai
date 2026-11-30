import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  obtenerAvisos, guardarPreferenciasAvisos, probarAvisos, marcarAvisoAtendido,
} from '../lib/api';
import { MARCA } from '../config/marca';
import { Grupo, Fila, Campo, BotonGuardar } from './ui/Grupo';

/**
 * Los avisos: lo que el agente le cuenta a la dueña, y si de verdad le llegó.
 *
 * Esta pantalla existe porque una compradora llegó de noche a una visita que
 * había agendado esa tarde y no la esperaba nadie. La alerta había salido, por
 * correo, y el proveedor la rechazó como rechazó todas las anteriores desde el
 * primer día. Nadie lo supo, porque no había dónde mirarlo.
 *
 * Por eso cada aviso muestra el resultado de cada canal, y lo que no se pudo
 * entregar sale arriba y en rojo.
 */
export default function TabAvisos() {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['avisos'],
    queryFn: obtenerAvisos,
    // Es la pantalla de las urgencias: se refresca sola.
    refetchInterval: 30000,
  });

  const refrescar = () => queryClient.invalidateQueries({ queryKey: ['avisos'] });

  if (isLoading) {
    return <p className="text-[15px] text-ios-etiqueta-2 px-1">Cargando los avisos…</p>;
  }

  const avisos = data?.avisos || [];
  const estado = data?.estado || {};
  const urgentesSinEntregar = avisos.filter(a => a.urgente && !a.entregado && !a.atendido_en);

  return (
    <div className="space-y-6">
      {urgentesSinEntregar.length > 0 && (
        <div className="rounded-[14px] bg-ios-rojo/[0.08] px-4 py-3.5">
          <p className="text-[15px] font-semibold text-ios-rojo leading-snug">
            {urgentesSinEntregar.length === 1
              ? 'Hay 1 aviso que NO te llegó'
              : `Hay ${urgentesSinEntregar.length} avisos que NO te llegaron`}
          </p>
          <p className="text-[13px] text-ios-etiqueta-2 mt-1 leading-snug">
            Están más abajo, marcados en rojo. Revísalos ahora y, para que no vuelva a pasar,
            mira “Cómo te aviso” y haz la prueba.
          </p>
        </div>
      )}

      <Canales estado={estado} preferencias={data?.preferencias} tipos={data?.tipos || []} alGuardar={refrescar} />

      <Grupo
        titulo={`Avisos (${avisos.length})`}
        descripcion="Lo que te fue avisando el agente, del más nuevo al más viejo. Marca “Ya lo atendí” en los que resolviste para que dejen de salir en tu resumen."
      >
        {avisos.length === 0 && (
          <Fila>
            <p className="text-[15px] text-ios-etiqueta-2">
              Todavía no hay ninguno. Van a aparecer acá cuando alguien agende una visita o pida hablar contigo.
            </p>
          </Fila>
        )}
        {avisos.map(aviso => <Aviso key={aviso.id} aviso={aviso} alCambiar={refrescar} />)}
      </Grupo>
    </div>
  );
}

function horaLegible(iso) {
  try {
    return new Date(iso).toLocaleString('es-PE', {
      timeZone: 'America/Lima', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function Aviso({ aviso, alCambiar }) {
  const marcar = useMutation({
    mutationFn: (atendido) => marcarAvisoAtendido(aviso.id, atendido),
    onSuccess: alCambiar,
    onError: () => toast.error('No se pudo actualizar el aviso'),
  });

  const noLlego = aviso.urgente && !aviso.entregado;
  const atendido = Boolean(aviso.atendido_en);

  return (
    <Fila className={noLlego && !atendido ? 'bg-ios-rojo/[0.05]' : ''}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[12px] font-medium text-ios-etiqueta-3 uppercase tracking-wide">
            {aviso.etiqueta} · {horaLegible(aviso.creado_en)}
          </p>
          <p className={`text-[15px] font-semibold leading-snug mt-0.5 ${atendido ? 'text-ios-etiqueta-2' : 'text-ios-etiqueta'}`}>
            {aviso.titulo}
          </p>
        </div>
        {atendido && (
          <span className="shrink-0 text-[12px] font-medium text-ios-verde bg-ios-verde/10 px-2 py-0.5 rounded-full">
            Atendido
          </span>
        )}
      </div>

      <p className="text-[13px] text-ios-etiqueta-2 mt-1.5 leading-snug whitespace-pre-line">
        {aviso.cuerpo}
      </p>

      <div className="mt-2 space-y-0.5">
        {aviso.canales.map(c => (
          <p key={c.canal} className={`text-[12px] leading-snug ${c.bien ? 'text-ios-verde' : 'text-ios-rojo'}`}>
            {c.bien ? '✓' : '✕'} {c.texto}
          </p>
        ))}
      </div>

      {aviso.tipo !== 'resumen_diario' && aviso.tipo !== 'prueba' && (
        <div className="flex gap-2 mt-2.5">
          {aviso.enlace_cliente && (
            <a
              href={aviso.enlace_cliente}
              target="_blank"
              rel="noreferrer"
              className="flex-1 text-center py-2 rounded-[10px] bg-marca-orange text-white
                         text-[15px] font-medium active:opacity-80 transition-opacity"
            >
              Escribirle
            </a>
          )}
          <button
            type="button"
            onClick={() => marcar.mutate(!atendido)}
            disabled={marcar.isPending}
            className="flex-1 py-2 rounded-[10px] bg-black/[0.06] text-[15px] font-medium
                       text-ios-etiqueta active:opacity-70 transition-opacity disabled:opacity-50"
          >
            {atendido ? 'Deshacer' : 'Ya lo atendí'}
          </button>
        </div>
      )}
    </Fila>
  );
}

function Canales({ estado, preferencias, tipos, alGuardar }) {
  const [whatsapp, setWhatsapp] = useState('');
  const [correo, setCorreo] = useState('');
  const [compartir, setCompartir] = useState(true);
  const [activos, setActivos] = useState({});
  const [resultadoPrueba, setResultadoPrueba] = useState(null);

  useEffect(() => {
    if (!preferencias) return;
    setWhatsapp(preferencias.whatsapp || '');
    setCompartir(preferencias.compartir_numero !== false);
    setActivos(preferencias.activos || {});
  }, [preferencias]);

  useEffect(() => {
    setCorreo(estado?.correo?.destino || '');
  }, [estado?.correo?.destino]);

  const guardar = useMutation({
    mutationFn: () => guardarPreferenciasAvisos({
      whatsapp, compartir_numero: compartir, activos, email_alertas: correo,
    }),
    onSuccess: () => { toast.success('Guardado'); alGuardar(); },
    onError: (e) => toast.error(e.message || 'No se pudo guardar'),
  });

  const probar = useMutation({
    mutationFn: probarAvisos,
    onSuccess: (r) => { setResultadoPrueba(r); alGuardar(); },
    onError: () => toast.error('No se pudo mandar la prueba'),
  });

  const ws = estado?.whatsapp || {};
  const explicacionCorreo = estado?.correo?.explicacion;

  return (
    <Grupo
      titulo="Cómo te aviso"
      descripcion={`${MARCA.agente} te avisa apenas alguien agenda una visita, cuando un cliente pide hablar contigo, y cada mañana con lo del día.`}
      accion={<BotonGuardar onClick={() => guardar.mutate()} guardando={guardar.isPending} />}
    >
      <Campo
        etiqueta="Tu WhatsApp personal"
        value={whatsapp}
        onChange={e => setWhatsapp(e.target.value)}
        placeholder="960 912 186"
        inputMode="tel"
        pista="Ahí te llegan los avisos. Cuando escribas desde ese número al agente, no te va a atender como a un cliente: te va a contestar con tu resumen del día."
      />

      {/* El estado de la ventana, que es lo único de WhatsApp que depende de
          ella: sin un mensaje suyo en las últimas 24 horas, WhatsApp no deja
          que el agente le escriba primero. */}
      {ws.numero && (
        <Fila className={ws.ventana_abierta || ws.con_plantilla ? '' : 'bg-ios-rojo/[0.05]'}>
          {ws.ventana_abierta ? (
            <p className="text-[13px] text-ios-verde leading-snug">
              ✓ WhatsApp abierto: los avisos te llegan al instante hasta el {horaLegible(ws.cierra_en)}.
              Cada vez que le escribes al agente, se renueva por 24 horas.
            </p>
          ) : ws.con_plantilla ? (
            <p className="text-[13px] text-ios-verde leading-snug">
              ✓ Los avisos te llegan por WhatsApp a cualquier hora.
            </p>
          ) : (
            <p className="text-[13px] text-ios-rojo leading-snug">
              ✕ Ahora mismo los avisos NO te pueden llegar por WhatsApp. WhatsApp solo deja que el agente te
              escriba durante 24 horas desde tu último mensaje. Mándale un “hola” desde tu celular y vuelven a llegar.
            </p>
          )}
        </Fila>
      )}

      <Fila onClick={() => setCompartir(v => !v)} className="cursor-pointer">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[15px] text-ios-etiqueta">Darle mi número al cliente que pide hablar conmigo</p>
            <p className="text-[12px] text-ios-etiqueta-3 mt-0.5 leading-snug">
              Si lo apagas, el agente solo le dice que tú le vas a escribir.
            </p>
          </div>
          <Interruptor encendido={compartir} />
        </div>
      </Fila>

      <Campo
        etiqueta="Correo para avisos"
        value={correo}
        onChange={e => setCorreo(e.target.value)}
        placeholder="tu@correo.com"
        inputMode="email"
        pista="Es el segundo canal, por si el WhatsApp no está abierto."
      />

      {explicacionCorreo && !explicacionCorreo.bien && (
        <Fila className="bg-ios-rojo/[0.05]">
          <p className="text-[13px] text-ios-rojo leading-snug">✕ {explicacionCorreo.texto}</p>
        </Fila>
      )}

      {tipos.map(t => (
        <Fila
          key={t.id}
          onClick={() => setActivos(a => ({ ...a, [t.id]: a[t.id] === false }))}
          className="cursor-pointer"
        >
          <div className="flex items-center justify-between gap-3">
            <p className="text-[15px] text-ios-etiqueta">{t.etiqueta}</p>
            <Interruptor encendido={activos[t.id] !== false} />
          </div>
        </Fila>
      ))}

      <Fila>
        <button
          type="button"
          onClick={() => probar.mutate()}
          disabled={probar.isPending}
          className="w-full py-2.5 rounded-[10px] bg-black/[0.06] text-[15px] font-medium
                     text-ios-etiqueta active:opacity-70 transition-opacity disabled:opacity-50"
        >
          {probar.isPending ? 'Mandando…' : 'Mandarme un aviso de prueba'}
        </button>

        {resultadoPrueba && (
          <div className="mt-2.5 space-y-1">
            {resultadoPrueba.canales.map(c => (
              <p key={c.canal} className={`text-[13px] leading-snug ${c.bien ? 'text-ios-verde' : 'text-ios-rojo'}`}>
                {c.bien ? '✓' : '✕'} {c.texto}
              </p>
            ))}
          </div>
        )}
      </Fila>
    </Grupo>
  );
}

function Interruptor({ encendido }) {
  return (
    <span
      role="switch"
      aria-checked={encendido}
      className={`relative shrink-0 w-[46px] h-[28px] rounded-full transition-colors duration-200
        ${encendido ? 'bg-ios-verde' : 'bg-black/[0.15]'}`}
    >
      <span
        className={`absolute top-[2px] left-[2px] w-[24px] h-[24px] rounded-full bg-white shadow
          transition-transform duration-200 ${encendido ? 'translate-x-[18px]' : ''}`}
      />
    </span>
  );
}
