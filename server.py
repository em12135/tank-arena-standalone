#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""迷宫坦克对战场的本地服务，由 start.bat 调用。

第一次运行：在本机 8766 端口提供这个文件夹里的页面，并打开浏览器。
服务已经在运行时再运行：不会起第二个。比赛页面还开着就把那个浏览器窗口切到前面，
页面已经关掉就重新打开一个。

只监听 127.0.0.1，别的电脑连不上。只用 Python 自带的库。
"""
import http.server
import json
import os
import socket
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser

HOST = '127.0.0.1'
PORT = 8766
URL = 'http://localhost:%d/' % PORT
APP = 'tank-arena'
PAGE_TITLE = '迷宫坦克 · 模型对战场'   # index.html 的标题，找浏览器窗口时用
ROOT = os.path.dirname(os.path.abspath(__file__))

# 现在开着的比赛页面。页面打开后会一直连着 /__alive，关掉页面连接就断
pages = set()
pages_lock = threading.Lock()
started = time.time()


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def do_GET(self):
        path = self.path.split('?', 1)[0]
        if path == '/__status':
            self.send_status()
        elif path == '/__alive':
            self.keep_alive()
        else:
            super().do_GET()

    def end_headers(self):
        # 每次都问一下文件有没有更新，更新了页面文件以后刷新就能看到新的
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def log_message(self, fmt, *args):
        pass  # 不在窗口里刷访问记录

    def send_status(self):
        with pages_lock:
            count = len(pages)
        body = json.dumps({'app': APP, 'pages': count, 'uptime': round(time.time() - started, 1)}).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def keep_alive(self):
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        me = object()
        with pages_lock:
            pages.add(me)
        try:
            # 每秒写一行空注释。页面关掉以后这里会写失败，就知道它不在了
            while True:
                self.wfile.write(b': ping\n\n')
                self.wfile.flush()
                time.sleep(1)
        except OSError:
            pass
        finally:
            with pages_lock:
                pages.discard(me)


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    # Windows 上"允许重用地址"会让两个程序同时占住同一个端口，所以在 Windows 上关掉它，并且独占端口
    allow_reuse_address = os.name != 'nt'

    def server_bind(self):
        if os.name == 'nt' and hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def probe():
    """看看端口上现在是什么。

    返回 None：没有东西在监听；返回字典：是这个程序的服务（'pages' 是开着的页面数，
    旧版 start.bat 起的服务不知道页面数，是 None）；返回 'other'：被别的程序占着。
    """
    try:
        with socket.create_connection((HOST, PORT), timeout=2):
            pass
    except OSError:
        return None
    base = 'http://%s:%d' % (HOST, PORT)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # 不走系统代理
    try:
        with opener.open(base + '/__status', timeout=3) as res:
            data = json.loads(res.read(4096).decode('utf-8'))
        if isinstance(data, dict) and data.get('app') == APP:
            return data
        return 'other'
    except urllib.error.HTTPError:
        # 旧版 start.bat 起的服务不认识 /__status，看首页是不是这个页面
        try:
            with opener.open(base + '/index.html', timeout=3) as res:
                if PAGE_TITLE.encode('utf-8') in res.read(4096):
                    return {'app': APP, 'pages': None}
        except (OSError, ValueError):
            pass
        return 'other'
    except (OSError, ValueError):
        return 'other'


def focus_page_window():
    """把显示着比赛页面的浏览器窗口切到最前面，成功返回 True。只在 Windows 上有用。

    靠窗口标题找：浏览器窗口的标题就是它当前显示的标签页的标题。
    所以比赛页面不是那个窗口当前显示的标签页时找不到。
    """
    if os.name != 'nt':
        return False
    try:
        import ctypes
        from ctypes import wintypes
        user32 = ctypes.windll.user32
        enum_proc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        user32.EnumWindows.argtypes = [enum_proc, wintypes.LPARAM]
        user32.IsWindowVisible.argtypes = [wintypes.HWND]
        user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
        user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        user32.IsIconic.argtypes = [wintypes.HWND]
        user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
        user32.SetForegroundWindow.argtypes = [wintypes.HWND]
        found = []

        def each(hwnd, _):
            if user32.IsWindowVisible(hwnd):
                size = user32.GetWindowTextLengthW(hwnd)
                if size:
                    buf = ctypes.create_unicode_buffer(size + 1)
                    user32.GetWindowTextW(hwnd, buf, size + 1)
                    if PAGE_TITLE in buf.value:
                        found.append(hwnd)
            return True

        user32.EnumWindows(enum_proc(each), 0)
        if not found:
            return False
        hwnd = found[0]
        if user32.IsIconic(hwnd):
            user32.ShowWindow(hwnd, 9)  # 9 = 从最小化恢复
        return bool(user32.SetForegroundWindow(hwnd))
    except Exception:
        return False


def already_running(status):
    """服务已经在运行：不起第二个，只把人带回页面。"""
    print('服务已经在运行，没有再启动第二个。')
    # 服务刚起来的头几秒，它自己打开的页面可能还没连上，等一等再判断页面开没开着
    while not status.get('pages') and status.get('uptime') is not None and status['uptime'] < 6:
        time.sleep(0.5)
        again = probe()
        if not isinstance(again, dict):
            break
        status = again
    if status.get('pages'):
        if focus_page_window():
            print('比赛页面还开着，已经把那个浏览器窗口切到前面。')
        else:
            print('比赛页面还开着，在浏览器里找标题是「%s」的标签页。' % PAGE_TITLE)
            print('（没有再开一个新的页面，免得同时开着两个。）')
    else:
        print('比赛页面没有开着，现在重新打开：' + URL)
        webbrowser.open(URL)
    time.sleep(4)  # 留几秒看清上面的话，然后窗口自己关掉
    return 0


def main():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors='replace')
        except (AttributeError, ValueError):
            pass
    status = probe()
    if status is None:
        try:
            httpd = Server((HOST, PORT), Handler)
        except OSError:
            # 两次启动几乎同时发生时，端口刚好被另一个抢先占了
            time.sleep(1)
            status = probe() or 'other'
    if isinstance(status, dict):
        return already_running(status)
    if status == 'other':
        print('本机的 %d 端口被别的程序占用了，服务起不来。' % PORT)
        print('关掉占用这个端口的程序再试，或者直接双击 index.html 打开。')
        return 2
    print('迷宫坦克对战场已启动：' + URL)
    print('浏览器会自动打开。比赛期间不要关这个窗口，关掉它服务就停了。')
    threading.Timer(0.3, webbrowser.open, args=(URL,)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
