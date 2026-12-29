"""Проверка страницы в настоящем браузере. Нужны Python, Playwright и браузер Edge.
Запуск из папки проекта: python tests/page_test.py [папка для снимков]"""
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SHOTS = Path(sys.argv[1]) if len(sys.argv) > 1 else None
CASES = {'payment': 'звонков: 0', 'dispute': 'спор открыт', 'ban': 'запрет', 'stranger': 'чужой адрес', 'twice': 'дважды',
         'crash': 'SMS у канала: 1', 'nodata': 'Надёжная оценка недоступна', 'error': 'не доставлен'}
done = []


def check(ok, text):
    if not ok:
        raise AssertionError(text)
    done.append(text)


def no_overflow(page, where):
    wide = page.evaluate("""() => { const w = document.documentElement.clientWidth;
      return [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > w + 1 && getComputedStyle(e).position !== 'absolute'; }).map((e) => e.tagName + ' ' + (e.id || e.textContent.slice(0, 30))).slice(0, 3); }""")
    check(not wide and page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), f'{where}: ничего не вылезает {wide or ""}')


def run(base, browser):
    problems = []
    outside = []

    def page_of(width, height, **more):
        page = browser.new_context(viewport={'width': width, 'height': height}, reduced_motion='reduce', **more).new_page()
        page.on('pageerror', lambda e: problems.append(str(e)))
        page.on('console', lambda m: problems.append(m.text) if m.type in ('error', 'warning') else None)
        page.on('request', lambda r: outside.append(r.url) if not r.url.startswith((base, 'data:')) else None)
        return page

    for width, height, scheme in ((1366, 768, 'light'), (390, 844, 'dark')):
        name = f'{width} {scheme}'
        page = page_of(width, height, color_scheme=scheme)
        page.goto(base)
        page.wait_for_selector('.queue')
        check(page.locator('#tour-next').bounding_box()['y'] < height - 40, f'{name}: главная кнопка видна без прокрутки')
        check('все данные выдуманы' in page.inner_text('#top'), f'{name}: сверху сказано, что данные выдуманы')
        no_overflow(page, f'{name}, начало')

        # Рассказ целиком с клавиатуры
        page.focus('#tour-next')
        seen = []
        for _ in range(9):
            page.keyboard.press('Enter')
            seen.append(page.inner_text('#tour h2'))
            no_overflow(page, f'{name}, шаг «{seen[-1]}»')
            if seen[-1] == 'Контакт остановлен':
                check('погашен' in page.inner_text('#tour'), f'{name}: после оплаты контакт остановлен')
            if seen[-1] == 'Повтор ничего не изменил':
                was, now = map(int, re.search(r'было (\d+) \S+, стало (\d+)', page.inner_text('#tour')).groups())
                check(was == now, f'{name}: повтор не добавил записей в журнал')
        check(len(set(seen)) == 9 and seen[-1] == 'Панель руководителя', f'{name}: рассказ прошёл все девять шагов с клавиатуры')
        check('33\u00a0400' in page.inner_text('#panel').replace(' ', '\u00a0'), f'{name}: погашение видно на панели')
        page.keyboard.press('Enter')

        for case, words in CASES.items():
            page.click(f'#case-{case}')
            check(words.lower() in page.inner_text('#tour').lower(), f'{name}: случай «{case}»')
            no_overflow(page, f'{name}, случай «{case}»')
            if SHOTS:
                page.screenshot(path=SHOTS / f'{width}-{case}.png', full_page=True)

        for tab in ('panel', 'forecast', 'rules', 'journal'):
            page.click(f'#tab-{tab}')
            if page.locator('#as').count():
                page.click('#as')
            no_overflow(page, f'{name}, раздел «{tab}»')
            if SHOTS:
                page.screenshot(path=SHOTS / f'{width}-{tab}.png', full_page=tab != 'journal')
        page.click('#j-check')
        check('Цепочка цела' in page.inner_text('main'), f'{name}: цепочка журнала цела')
        page.click('#j-forge')
        check('подменили автора' in page.inner_text('main') and 'Настоящий журнал не тронут' in page.inner_text('main'), f'{name}: подделка в копии замечена')
        page.context.close()

    # Ручная работа: загрузка, разрешение, отправка, спор, повторная попытка, передача
    page = page_of(1366, 768)
    page.goto(base)
    page.click('#load')
    check('новых 6, обновлено 16, с ошибками 2' in page.inner_text('.queue'), 'выгрузка загружена кнопкой')
    page.click('#go-ДМ-1017')
    page.click('#ask')
    check('Разрешено до 10:15' in page.inner_text('.next'), 'разрешение на 15 минут')
    page.click('#send')
    check('SMS: доставлен' in page.inner_text('.next'), 'тестовое SMS доставлено')
    page.click('#ev-dispute\\.opened')
    check('Не связываться' in page.inner_text('.next'), 'после спора модуль советует не связываться')
    page.click('#ask')
    check('Нельзя' in page.inner_text('.say') and page.locator('#send').count() == 0, 'после спора разрешения нет')
    page.click('#go-ДМ-1002')
    page.click('#boss-move')
    check('причин' in page.inner_text('.say').lower(), 'передача без причины не проходит')
    page.fill('#boss-why', 'Отпуск')
    page.click('#boss-move')
    check(re.search(r'Был Специалист \S, стал Специалист \S', page.inner_text('.say')), 'задача передана другому')
    check('Причина: Отпуск' in page.inner_text('main'), 'передача с причиной видна в истории')
    page.click('#plus-day')
    page.select_option('#who', 'spec-a')
    check('Мои задачи' in page.inner_text('.queue') and page.locator('#boss-move').count() == 0, 'специалист видит свои задачи и не видит решений старшего')
    page.click('.item >> nth=0')
    page.click('#ev-dispute\\.opened')
    check('Отмечено. Контакты остановлены. Задачу ведёт Старший Г' in page.inner_text('.card'), 'специалист отметил спор и видит, что отметка принята и кто ведёт дальше')
    page.select_option('#who', 'senior-g')

    # Свой файл: чужая разметка остаётся текстом, настоящий телефон не принимается
    sample = (ROOT / 'data' / 'prosrochka-2027-02-02.csv').read_text(encoding='utf-8').splitlines()
    head, first = sample[0], sample[1].split(';')
    names = head.split(';')
    evil = list(first)
    evil[names.index('договор')] = 'ЧУЖ-1'
    evil[names.index('псевдоним')] = '<img src=x onerror=alert(1)>'
    real = list(first)
    real[names.index('договор')] = 'ЧУЖ-2'
    real[names.index('телефон')] = '+7 100 000 00 01'
    page.click('#own > summary')
    page.set_input_files('#file', files=[{'name': 'свой.csv', 'mimeType': 'text/csv', 'buffer': '\n'.join([head, ';'.join(evil), ';'.join(real)]).encode()}])
    page.wait_for_selector('#load-more[open]')
    text = page.inner_text('.queue')
    check('ЧУЖ-2' in text and page.locator('main img').count() == 0, 'свой файл: лишний телефон отклонён, разметка осталась текстом')
    check('Контакты по ним остановлены' not in text, 'файл за ту же дату другие договоры не трогает')

    # Выгрузка за новый день из Excel, в Windows-1251, без остальных договоров: по ним контакты стоят
    late = list(evil)
    late[names.index('договор')] = 'ЧУЖ-3'
    late[names.index('данные_на')] = '2027-02-03'
    page.set_input_files('#file', files=[{'name': 'новый.csv', 'mimeType': 'text/csv', 'buffer': '\n'.join([head, ';'.join(late)]).encode('cp1251')}])
    page.wait_for_function("document.querySelector('.queue').innerText.includes('Контакты по ним остановлены')")
    page.click('#go-ДМ-1009')
    check('этого договора нет, сверьте с CRM' in page.inner_text('.next'), 'договора нет в новой выгрузке: контактов нет, причина видна')

    # Руководитель не видит ни карточек, ни журнала
    page.select_option('#who', 'head-d')
    for tab in ('queue', 'journal'):
        page.click(f'#tab-{tab}')
        check(page.locator('#as').count() == 1 and page.locator('.log').count() == 0, f'руководитель: раздел «{tab}» закрыт')
    page.context.close()

    check(not problems, f'в консоли пусто {problems[:3]}')
    check(not outside, f'страница не ходит на чужие адреса {outside[:3]}')


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    if SHOTS:
        SHOTS.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as data:
        server = subprocess.Popen(['node', 'server/server.js'], cwd=ROOT, stdout=subprocess.PIPE, text=True, encoding='utf-8',
                                  env={**os.environ, 'PORT': '0', 'DATA_DIR': data})
        try:
            base = re.search(r'http://[^/\s]+/', server.stdout.readline()).group(0)
            with sync_playwright() as p:
                browser = p.chromium.launch(channel='msedge', headless=True)
                try:
                    run(base, browser)
                finally:
                    browser.close()
        finally:
            server.terminate()
            server.wait()
    print(f'Страница проверена, пунктов: {len(done)}')


if __name__ == '__main__':
    main()
