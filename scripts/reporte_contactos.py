"""Arma el Excel de clientes por contactar a partir de reportes/contactos.json.

Lo llama scripts/reporte-contactos.mjs, que es el que lee la base. Este
archivo solo dibuja: tres hojas, con la lista ordenada, un enlace por fila que
abre el chat de WhatsApp con el mensaje ya escrito, y una columna de Estado
para que la dueña vaya marcando a quién ya le escribió.

Uso:  python scripts/reporte_contactos.py <contactos.json> <salida.xlsx> [lista-anterior.xlsx]

Con la lista anterior, el Estado y las Notas que la dueña dejó ahí pasan a las
mismas personas en la lista nueva (se cruzan por número): antes cada lista
nueva empezaba todo en «Pendiente» y ella perdía lo que había anotado.
"""

import json
import math
import sys
from datetime import datetime

from openpyxl import Workbook
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

FUENTE = "Arial"
HOJA = "Por contactar"
FILA_ENCABEZADO = 4
PRIMERA = FILA_ENCABEZADO + 1

ETIQUETA = {1: "1 · Hoy", 2: "2 · Esta semana", 3: "3 · Cuando puedas"}
ESTADOS = ["Pendiente", "Contactado", "Respondió", "Agendó visita", "No le interesa"]

OSCURO = "1F2937"
NARANJA = "EA580C"
GRIS_TEXTO = "4B5563"
BORDE = Border(bottom=Side(style="thin", color="E5E7EB"))

# Fondo y letra de cada prioridad.
COLOR_PRIORIDAD = {
    1: ("FEE2E2", "B91C1C"),
    2: ("FEF3C7", "92400E"),
    3: ("F3F4F6", "4B5563"),
}

DIAS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"]
MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto",
         "septiembre", "octubre", "noviembre", "diciembre"]

# (encabezado, ancho, ¿ajusta el texto?)
# Lo que se usa para trabajar va a la izquierda y junto: qué hacer, con quién,
# por qué, y dónde anotar. Lo de consulta queda a la derecha.
COLUMNAS = [
    ("Prioridad", 16, False),
    ("Escribirle", 16, False),
    ("Estado", 15, False),
    ("Por qué escribirle", 34, True),
    ("Nombre", 20, True),
    ("WhatsApp", 14, False),
    ("Proyecto", 28, True),
    ("Días desde su último mensaje", 11, False),
    ("Lo último que dijo", 42, True),
    ("Qué busca", 38, True),
    ("Notas", 30, True),
    ("Su último mensaje", 12, False),
    ("Mensajes suyos", 10, False),
    ("Mensaje que le puedes mandar", 64, True),
]
COLUMNA_DIAS = "Días desde su último mensaje"
COL = {nombre: i + 1 for i, (nombre, _, _) in enumerate(COLUMNAS)}


def fuente(**opciones):
    return Font(name=FUENTE, **opciones)


def fecha_larga(momento):
    return f"{DIAS[momento.weekday()]} {momento.day} de {MESES[momento.month - 1]} de {momento.year}"


def telefono_legible(numero):
    """+51960912186 → 960 912 186. Los que no son de Perú quedan con su código."""
    digitos = "".join(c for c in str(numero) if c.isdigit())
    if len(digitos) == 11 and digitos.startswith("51"):
        local = digitos[2:]
        return f"{local[:3]} {local[3:6]} {local[6:]}"
    return f"+{digitos}"


def clave_de_telefono(texto):
    """'960 912 186' o '+51960912186' → '51960912186', para cruzar dos listas."""
    digitos = "".join(c for c in str(texto or "") if c.isdigit())
    if len(digitos) == 9:
        digitos = "51" + digitos
    return digitos


def leer_anterior(ruta):
    """Estado y Notas que la dueña dejó en la lista anterior, por número.

    Devuelve {} si no hay lista, si no se puede abrir o si no tiene las
    columnas: la lista nueva sale igual, con todo en «Pendiente».
    """
    if not ruta:
        return {}
    try:
        from openpyxl import load_workbook
        libro = load_workbook(ruta, read_only=True, data_only=True)
    except Exception as error:  # un archivo abierto en Excel o dañado no frena el reporte
        print(f"No pude leer la lista anterior ({error}); el Estado empieza en Pendiente.")
        return {}
    if HOJA not in libro.sheetnames:
        return {}
    ws = libro[HOJA]
    encabezado = [c.value for c in next(ws.iter_rows(min_row=FILA_ENCABEZADO, max_row=FILA_ENCABEZADO))]
    if not all(n in encabezado for n in ("WhatsApp", "Estado", "Notas")):
        return {}
    i_tel, i_estado, i_notas = (encabezado.index(n) for n in ("WhatsApp", "Estado", "Notas"))

    previos = {}
    for fila in ws.iter_rows(min_row=PRIMERA, values_only=True):
        valor = lambda i: fila[i] if i < len(fila) else None  # noqa: E731
        clave = clave_de_telefono(valor(i_tel))
        estado, notas = valor(i_estado), valor(i_notas)
        if not clave or not ((estado and estado != "Pendiente") or notas):
            continue
        previos[clave] = {"estado": estado if estado in ESTADOS else None, "notas": notas}
    libro.close()
    return previos


def alto_de_fila(fila_textos):
    """Alto para que entre el texto más largo, con tope: una fila enorme no se puede leer en el celular."""
    lineas = 1
    for texto, ancho in fila_textos:
        if texto:
            lineas = max(lineas, math.ceil(len(str(texto)) / max(ancho - 2, 8)))
    return min(max(lineas, 2), 5) * 14.5


def hoja_de_contactos(wb, datos, previos=None):
    previos = previos or {}
    ws = wb.active
    ws.title = HOJA
    filas = datos["filas"]
    copiados = sum(1 for f in filas if clave_de_telefono(f["telefono"]) in previos)
    ultima = PRIMERA + max(len(filas), 1) - 1
    generado = datetime.fromisoformat(datos["generado"])

    # ── Título y cómo se usa, arriba de todo ──
    ws["A1"] = f"Clientes por contactar — {datos['duena']}"
    ws["A1"].font = fuente(size=16, bold=True, color=OSCURO)
    ws["A2"] = (f"Lista del {fecha_larga(generado)} · {len(filas)} clientes, los más urgentes arriba."
                + (f" El Estado y las Notas de {copiados} vienen de tu lista anterior." if copiados else ""))
    ws["A2"].font = fuente(size=10, color=GRIS_TEXTO)
    ws["A3"] = ("Cómo se usa: toca «Abrir WhatsApp» (se abre el chat con el mensaje ya escrito, lo puedes cambiar), "
                "envíalo y cambia el Estado de esa fila. Las columnas naranjas son las que llenas tú.")
    ws["A3"].font = fuente(size=10, bold=True, color=NARANJA)
    ws.row_dimensions[1].height = 26
    ws.row_dimensions[3].height = 18

    # ── Encabezados ──
    for indice, (titulo, ancho, _) in enumerate(COLUMNAS, start=1):
        celda = ws.cell(row=FILA_ENCABEZADO, column=indice, value=titulo)
        celda.font = fuente(size=10, bold=True, color="FFFFFF")
        celda.fill = PatternFill("solid", start_color=OSCURO)
        celda.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
        ws.column_dimensions[get_column_letter(indice)].width = ancho
    ws.row_dimensions[FILA_ENCABEZADO].height = 44

    # Las dos columnas que ella llena, marcadas en el encabezado.
    for nombre in ("Estado", "Notas"):
        ws.cell(row=FILA_ENCABEZADO, column=COL[nombre]).fill = PatternFill("solid", start_color=NARANJA)

    # ── Una fila por cliente ──
    ancho = {nombre: a for nombre, a, _ in COLUMNAS}
    for n, f in enumerate(filas):
        r = PRIMERA + n
        fondo, letra = COLOR_PRIORIDAD[f["prioridad"]]

        prioridad = ws.cell(row=r, column=COL["Prioridad"], value=ETIQUETA[f["prioridad"]])
        prioridad.font = fuente(size=10, bold=True, color=letra)
        prioridad.fill = PatternFill("solid", start_color=fondo)

        # El enlace es de la celda, no una fórmula HYPERLINK: la fórmula se
        # rompe pasados los 255 caracteres y estos enlaces llevan el mensaje.
        enlace = ws.cell(row=r, column=COL["Escribirle"], value="Abrir WhatsApp")
        enlace.hyperlink = f["enlace"]
        enlace.font = fuente(size=10, bold=True, underline="single", color="0B6E4F")

        previo = previos.get(clave_de_telefono(f["telefono"]), {})
        ws.cell(row=r, column=COL["Estado"], value=previo.get("estado") or "Pendiente").font = fuente(size=10, bold=True)
        if previo.get("notas"):
            ws.cell(row=r, column=COL["Notas"], value=previo["notas"])
        ws.cell(row=r, column=COL["Por qué escribirle"], value=f["motivo"])
        ws.cell(row=r, column=COL["Nombre"], value=f["nombre"] or None)
        ws.cell(row=r, column=COL["WhatsApp"], value=telefono_legible(f["telefono"]))
        ws.cell(row=r, column=COL["Proyecto"], value=f["proyecto"] or None)

        cuando = ws.cell(row=r, column=COL["Su último mensaje"], value=datetime.fromisoformat(f["ultimo_mensaje"]))
        cuando.number_format = "dd/mm/yyyy"

        # Se calcula sola cada vez que se abre el archivo.
        letra_fecha = get_column_letter(COL["Su último mensaje"])
        dias = ws.cell(row=r, column=COL[COLUMNA_DIAS], value=f"=TODAY()-INT({letra_fecha}{r})")
        dias.number_format = "0"

        ws.cell(row=r, column=COL["Mensajes suyos"], value=f["mensajes_suyos"]).number_format = "0"
        ws.cell(row=r, column=COL["Lo último que dijo"], value=f["lo_ultimo_que_dijo"] or None)
        ws.cell(row=r, column=COL["Qué busca"], value=f["que_busca"] or None)
        ws.cell(row=r, column=COL["Mensaje que le puedes mandar"], value=f["mensaje"])

        con_letra_propia = (COL["Prioridad"], COL["Escribirle"], COL["Estado"])
        for indice, (nombre, _, ajusta) in enumerate(COLUMNAS, start=1):
            celda = ws.cell(row=r, column=indice)
            if indice not in con_letra_propia:
                celda.font = fuente(size=10, color=OSCURO)
            centrado = nombre in (COLUMNA_DIAS, "Su último mensaje", "Mensajes suyos")
            celda.alignment = Alignment(
                horizontal="center" if centrado else "left", vertical="top", wrap_text=ajusta)
            celda.border = BORDE

        ws.row_dimensions[r].height = alto_de_fila([
            (f["motivo"], ancho["Por qué escribirle"]),
            (f["nombre"], ancho["Nombre"]),
            (f["proyecto"], ancho["Proyecto"]),
            (f["lo_ultimo_que_dijo"], ancho["Lo último que dijo"]),
            (f["que_busca"], ancho["Qué busca"]),
            (f["mensaje"], ancho["Mensaje que le puedes mandar"]),
        ])

    # ── El Estado se elige de una lista ──
    letra_estado = get_column_letter(COL["Estado"])
    lista = DataValidation(type="list", formula1='"' + ",".join(ESTADOS) + '"', allow_blank=False)
    lista.error = "Elige uno de la lista."
    lista.errorTitle = "Estado"
    lista.prompt = "Cámbialo cuando le escribas."
    lista.promptTitle = "Estado"
    ws.add_data_validation(lista)
    lista.add(f"{letra_estado}{PRIMERA}:{letra_estado}{ultima}")

    # ── Y pinta la fila según cómo va ──
    todo = f"A{PRIMERA}:{get_column_letter(len(COLUMNAS))}{ultima}"
    reglas = [
        ("Agendó visita", PatternFill("solid", start_color="DCFCE7", end_color="DCFCE7"), fuente(color="166534", bold=True)),
        ("Respondió", PatternFill("solid", start_color="DBEAFE", end_color="DBEAFE"), None),
        ("Contactado", PatternFill("solid", start_color="F9FAFB", end_color="F9FAFB"), fuente(color="9CA3AF")),
        ("No le interesa", None, fuente(color="9CA3AF", strike=True)),
    ]
    for estado, relleno, letra_regla in reglas:
        opciones = {"formula": [f'${letra_estado}{PRIMERA}="{estado}"']}
        if relleno:
            opciones["fill"] = relleno
        if letra_regla:
            opciones["font"] = letra_regla
        ws.conditional_formatting.add(todo, FormulaRule(**opciones))

    # Solo se fijan los encabezados. Fijar también columnas se come toda la
    # pantalla en un celular, que es donde más se va a abrir este archivo.
    ws.freeze_panes = ws.cell(row=PRIMERA, column=1)
    ws.auto_filter.ref = f"A{FILA_ENCABEZADO}:{get_column_letter(len(COLUMNAS))}{ultima}"
    ws.sheet_view.showGridLines = False
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_title_rows = f"{FILA_ENCABEZADO}:{FILA_ENCABEZADO}"

    return PRIMERA, ultima


def hoja_resumen(wb, datos, primera, ultima):
    ws = wb.create_sheet("Resumen")
    ws.sheet_view.showGridLines = False
    ws.column_dimensions["A"].width = 60
    ws.column_dimensions["B"].width = 13
    ws.column_dimensions["C"].width = 13

    def rango(nombre):
        letra = get_column_letter(COL[nombre])
        return f"'{HOJA}'!${letra}${primera}:${letra}${ultima}"

    prioridad, estado, proyecto, telefono = rango("Prioridad"), rango("Estado"), rango("Proyecto"), rango("WhatsApp")
    generado = datetime.fromisoformat(datos["generado"])

    ws["A1"] = "Resumen"
    ws["A1"].font = fuente(size=16, bold=True, color=OSCURO)
    ws["A2"] = f"Con la lista del {fecha_larga(generado)}. Los números se actualizan solos cuando cambias un Estado."
    ws["A2"].font = fuente(size=10, color=GRIS_TEXTO)

    def titulo(fila, textos):
        for columna, texto in enumerate(textos, start=1):
            celda = ws.cell(row=fila, column=columna, value=texto)
            celda.font = fuente(size=10, bold=True, color="FFFFFF")
            celda.fill = PatternFill("solid", start_color=OSCURO)
            celda.alignment = Alignment(horizontal="left" if columna == 1 else "center", vertical="center")

    def dato(fila, columna, valor, formato="0", negrita=False):
        celda = ws.cell(row=fila, column=columna, value=valor)
        celda.font = fuente(size=10, bold=negrita, color=OSCURO)
        celda.border = BORDE
        if columna > 1:
            celda.number_format = formato
            celda.alignment = Alignment(horizontal="center")
        return celda

    # ── Por prioridad ──
    f = 4
    titulo(f, ["A quién escribirle", "Clientes", "Faltan"])
    for nivel in (1, 2, 3):
        f += 1
        fondo, letra = COLOR_PRIORIDAD[nivel]
        etiqueta = dato(f, 1, ETIQUETA[nivel], negrita=True)
        etiqueta.fill = PatternFill("solid", start_color=fondo)
        etiqueta.font = fuente(size=10, bold=True, color=letra)
        dato(f, 2, f"=COUNTIF({prioridad},A{f})")
        dato(f, 3, f'=COUNTIFS({prioridad},A{f},{estado},"Pendiente")')
    f += 1
    dato(f, 1, "Total", negrita=True)
    dato(f, 2, f"=SUM(B{f - 3}:B{f - 1})", negrita=True)
    dato(f, 3, f"=SUM(C{f - 3}:C{f - 1})", negrita=True)
    fila_total = f

    # ── Cómo vas ──
    f += 2
    titulo(f, ["Cómo vas", "Clientes", "Del total"])
    for nombre in ESTADOS:
        f += 1
        dato(f, 1, nombre)
        dato(f, 2, f"=COUNTIF({estado},A{f})")
        dato(f, 3, f"=IF($B${fila_total}=0,0,B{f}/$B${fila_total})", formato="0%")

    # ── Por proyecto ──
    f += 2
    titulo(f, ["Por proyecto", "Clientes", "Faltan"])
    proyectos = sorted({fila["proyecto"] for fila in datos["filas"] if fila["proyecto"]})
    for nombre in proyectos:
        f += 1
        dato(f, 1, nombre)
        dato(f, 2, f"=COUNTIF({proyecto},A{f})")
        dato(f, 3, f'=COUNTIFS({proyecto},A{f},{estado},"Pendiente")')
    f += 1
    dato(f, 1, "No se sabe qué proyecto le interesa")
    dato(f, 2, f"=COUNTA({telefono})-COUNTA({proyecto})")
    dato(f, 3, f'=COUNTIFS({proyecto},"",{estado},"Pendiente")')

    # ── Quiénes no están en la lista ──
    # Estos números no salen de la hoja: se contaron al generar el archivo,
    # de la base de conversaciones del agente.
    fuera = datos["fuera"]
    f += 2
    titulo(f, ["No están en la lista", "Clientes", ""])
    for texto, cuantos in [
        ("Ya tienen una visita agendada (hoja «Próximas visitas»)", fuera.get("con_visita_agendada", 0)),
        ("Llegaron sin número de teléfono (no se les puede escribir)", fuera.get("sin_numero", 0)),
        ("Dijeron que no les interesa", fuera.get("dijo_que_no", 0)),
        ("Ya separaron o compraron después de su visita", fuera.get("ya_compraron", 0)),
    ]:
        f += 1
        dato(f, 1, texto)
        dato(f, 2, cuantos)
    f += 1
    ws.merge_cells(start_row=f, start_column=1, end_row=f, end_column=3)
    nota = ws.cell(row=f, column=1, value=(
        f"Contados el {fecha_larga(generado)} en las conversaciones del agente; no cambian al editar el archivo."))
    nota.font = fuente(size=9, italic=True, color=GRIS_TEXTO)
    nota.alignment = Alignment(wrap_text=True, vertical="top")
    ws.row_dimensions[f].height = 26

    # ── Cómo se usa ──
    pasos = [
        ("Cómo usar este archivo", True),
        ("1. Abre la hoja «Por contactar». Arriba están los más urgentes (rojo), luego los de esta semana "
         "(amarillo) y al final los demás (gris).", False),
        ("2. Lee «Por qué escribirle» y «Lo último que dijo» para acordarte de quién es.", False),
        ("3. Toca «Abrir WhatsApp». Se abre el chat de esa persona con el mensaje ya escrito. "
         "Cámbialo si quieres y envíalo: no se manda solo.", False),
        ("4. Vuelve al archivo y cambia el Estado de esa fila. La fila cambia de color para que veas a quién "
         "ya le escribiste.", False),
        ("Qué celdas se llenan", True),
        ("Solo dos columnas, las de encabezado naranja: «Estado» (se elige de la lista: Pendiente, Contactado, "
         "Respondió, Agendó visita, No le interesa) y «Notas» (texto libre).", False),
        ("Ejemplo — Estado: Contactado · Notas: «3/12, dice que va con su esposo el sábado en la tarde».", False),
        ("Los precios y los horarios no van en los mensajes sugeridos a propósito: ponlos tú al escribir, "
         "que eres quien sabe qué hay disponible ese día.", False),
    ]
    # Va debajo de las tablas y a todo el ancho: al lado, cada párrafo le
    # estiraba la fila a la tabla de la izquierda.
    f += 1
    for texto, es_titulo in pasos:
        f += 1
        ws.merge_cells(start_row=f, start_column=1, end_row=f, end_column=3)
        celda = ws.cell(row=f, column=1, value=texto)
        if es_titulo:
            celda.font = fuente(size=10, bold=True, color="FFFFFF")
            celda.fill = PatternFill("solid", start_color=NARANJA)
            celda.alignment = Alignment(vertical="center")
            ws.row_dimensions[f].height = 18
        else:
            celda.font = fuente(size=10, color=OSCURO)
            celda.alignment = Alignment(wrap_text=True, vertical="top")
            ws.row_dimensions[f].height = max(1, math.ceil(len(texto) / 84)) * 14.5 + 3

    ws.page_setup.orientation = "portrait"
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True


def hoja_visitas(wb, datos):
    ws = wb.create_sheet("Próximas visitas")
    ws.sheet_view.showGridLines = False
    ws["A1"] = "Próximas visitas"
    ws["A1"].font = fuente(size=16, bold=True, color=OSCURO)
    ws["A2"] = "Las que ya están agendadas. A estos clientes no hay que recuperarlos: hay que confirmarles el día antes."
    ws["A2"].font = fuente(size=10, color=GRIS_TEXTO)

    columnas = [("Fecha", 14), ("Hora", 9), ("Nombre", 28), ("Proyecto", 30), ("Notas", 52), ("Escribirle", 17)]
    for indice, (texto, ancho) in enumerate(columnas, start=1):
        celda = ws.cell(row=4, column=indice, value=texto)
        celda.font = fuente(size=10, bold=True, color="FFFFFF")
        celda.fill = PatternFill("solid", start_color=OSCURO)
        ws.column_dimensions[get_column_letter(indice)].width = ancho

    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True

    if not datos["proximas"]:
        ws["A5"] = "No hay ninguna visita agendada de hoy en adelante."
        ws["A5"].font = fuente(size=10, italic=True, color=GRIS_TEXTO)
        return

    for n, v in enumerate(datos["proximas"]):
        r = 5 + n
        momento = datetime.fromisoformat(v["fecha"])
        ws.cell(row=r, column=1, value=momento).number_format = "ddd dd/mm/yyyy"
        ws.cell(row=r, column=2, value=momento.strftime("%H:%M"))
        ws.cell(row=r, column=3, value=v["nombre"] or None)
        ws.cell(row=r, column=4, value=v["proyecto"] or None)
        ws.cell(row=r, column=5, value=v["notas"] or None)
        for columna in range(1, 6):
            celda = ws.cell(row=r, column=columna)
            celda.font = fuente(size=10, color=OSCURO)
            celda.alignment = Alignment(horizontal="left", vertical="top", wrap_text=columna == 5)
            celda.border = BORDE
        if v["enlace"]:
            enlace = ws.cell(row=r, column=6, value="Abrir WhatsApp")
            enlace.hyperlink = v["enlace"]
            enlace.font = fuente(size=10, bold=True, underline="single", color="0B6E4F")


def main():
    entrada, salida = sys.argv[1], sys.argv[2]
    anterior = sys.argv[3] if len(sys.argv) > 3 else None
    with open(entrada, encoding="utf-8") as archivo:
        datos = json.load(archivo)

    previos = leer_anterior(anterior)
    if anterior:
        print(f"De la lista anterior: {len(previos)} con Estado o Notas.")

    wb = Workbook()
    primera, ultima = hoja_de_contactos(wb, datos, previos)
    hoja_resumen(wb, datos, primera, ultima)
    hoja_visitas(wb, datos)
    # openpyxl guarda las fórmulas sin su resultado: que Excel las calcule al abrir.
    wb.calculation.fullCalcOnLoad = True
    wb.save(salida)
    print(f"Excel listo: {salida}")


if __name__ == "__main__":
    main()
