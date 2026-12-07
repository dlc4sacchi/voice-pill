#!/usr/bin/env python3
"""Record the isolated virtual monitor through Mutter's PipeWire stream."""

from pathlib import Path
import sys
import threading

import gi

gi.require_version("Gst", "1.0")
from gi.repository import Gio, GLib, Gst

output, duration, trigger = sys.argv[1:]
duration = float(duration)
service = "org.gnome.Mutter.ScreenCast"
bus = Gio.bus_get_sync(Gio.BusType.SESSION)
loop = GLib.MainLoop()
Gst.init(None)


def call(path, interface, method, parameters=None):
    return bus.call_sync(service, path, interface, method, parameters,
                         None, Gio.DBusCallFlags.NONE, 5000, None)


base = "/org/gnome/Mutter/ScreenCast"
session, = call(base, service, "CreateSession", GLib.Variant("(a{sv})", ({},))).unpack()
stream, = call(
    session, f"{service}.Session", "RecordArea",
    GLib.Variant("(iiiia{sv})", (0, 0, 1920, 1080, {"cursor-mode": GLib.Variant("u", 0)})),
).unpack()

pipeline = None
first_buffer = threading.Event()
result = 1


def stop_with_error(message):
    print(message, file=sys.stderr)
    loop.quit()
    return GLib.SOURCE_REMOVE


def finish():
    if not pipeline.send_event(Gst.Event.new_eos()):
        return stop_with_error("The recording pipeline could not finalize.")
    GLib.timeout_add_seconds(8, stop_with_error, "Timed out finalizing MP4.")
    return GLib.SOURCE_REMOVE


def start_demo():
    Path(trigger).touch()
    GLib.timeout_add(int(duration * 1000), finish)
    return GLib.SOURCE_REMOVE


def handle_buffer(_pad, _info):
    if not first_buffer.is_set():
        first_buffer.set()
        GLib.timeout_add(300, start_demo)
    return Gst.PadProbeReturn.OK


def check_startup():
    if not first_buffer.is_set():
        return stop_with_error("No frame arrived from the Mutter PipeWire stream.")
    return GLib.SOURCE_REMOVE


def handle_message(_bus, message):
    global result
    if message.type == Gst.MessageType.ERROR:
        error, debug = message.parse_error()
        stop_with_error(f"{error.message}\n{debug}")
    elif message.type == Gst.MessageType.EOS:
        result = 0
        loop.quit()


def connect_stream(_bus, _sender, _path, _interface, _signal, parameters):
    global pipeline
    node, = parameters.unpack()
    pipeline = Gst.parse_launch(
        f"pipewiresrc path={node} name=source ! queue ! videoconvert ! "
        "videorate ! video/x-raw,format=I420,framerate=60/1 ! "
        "x264enc speed-preset=ultrafast tune=zerolatency quantizer=16 pass=quant key-int-max=60 ! "
        "h264parse ! mp4mux faststart=true ! filesink name=recording"
    )
    pipeline.get_by_name("recording").set_property("location", output)
    source = pipeline.get_by_name("source")
    source.get_static_pad("src").add_probe(
        Gst.PadProbeType.BUFFER, handle_buffer
    )
    messages = pipeline.get_bus()
    messages.add_signal_watch()
    messages.connect("message", handle_message)
    pipeline.set_state(Gst.State.PLAYING)


bus.signal_subscribe(
    service, f"{service}.Stream", "PipeWireStreamAdded", stream, None,
    Gio.DBusSignalFlags.NONE, connect_stream,
)
GLib.timeout_add_seconds(10, check_startup)
try:
    call(session, f"{service}.Session", "Start")
    loop.run()
finally:
    if pipeline is not None:
        pipeline.set_state(Gst.State.NULL)
    call(session, f"{service}.Session", "Stop")

sys.exit(result)
