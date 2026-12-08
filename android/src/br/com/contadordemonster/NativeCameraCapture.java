package br.com.contadordemonster;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.ColorMatrix;
import android.graphics.ColorMatrixColorFilter;
import android.graphics.Paint;
import android.graphics.Rect;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

final class NativeCameraCapture implements AutoCloseable {
    private static final String JPEG_PREFIX = "data:image/jpeg;base64,";
    private final WebView web;
    private final NativeTextRecognition reader;
    private final JSONObject barcodes;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private int request = -1;
    private boolean closed;

    NativeCameraCapture(WebView web, NativeTextRecognition reader) {
        this.web = web;
        this.reader = reader;
        barcodes = loadBarcodes();
    }

    @JavascriptInterface
    public void analyze(int id, String image) {
        main.post(() -> {
            if (closed || id < 0) return;
            if (request >= 0) {
                reply(id, "error", "camera_busy", null);
                return;
            }
            request = id;
            if (image == null || image.length() > 2800000 || !image.startsWith(JPEG_PREFIX)) {
                finish("error", "capture_unavailable", null);
                return;
            }
            worker.execute(() -> process(id, image));
        });
    }

    private void process(int id, String data) {
        Bitmap image = decode(data);
        if (image == null) {
            main.post(() -> finish("error", "capture_unavailable", null));
            return;
        }
        int width = image.getWidth();
        int height = image.getHeight();
        int[] pixels = new int[width * height];
        image.getPixels(pixels, 0, width, 0, 0, width, height);
        String code = CanBarcode.read(pixels, width, height);
        main.post(() -> {
            if (closed) {
                image.recycle();
            } else if (code != null && barcodes.has(code)) {
                image.recycle();
                finish("result", code, null);
            } else {
                readLabel(id, image, code);
            }
        });
    }

    private void readLabel(int id, Bitmap image, String code) {
        Runnable timeout = () -> {
            if (request == id) finish("result", code, null);
        };
        main.postDelayed(timeout, 5200);
        reader.readPhoto(image, initialText -> {
            if (closed || request != id) {
                image.recycle();
                return;
            }

            // Return the first pass right away if the label identifies the can.
            reply(id, "text", code, initialText);
            main.removeCallbacks(timeout);
            Bitmap band = upperLabel(image);
            image.recycle();
            Runnable bandTimeout = () -> {
                if (request == id) finish("result", code, initialText);
            };
            main.postDelayed(bandTimeout, 1800);
            reader.readPhoto(band, extraText -> {
                band.recycle();
                main.removeCallbacks(bandTimeout);
                if (request == id) {
                    String combined = (initialText == null ? "" : initialText) + "\n"
                        + (extraText == null ? "" : extraText);
                    finish("result", code, combined.trim());
                }
            });
        });
    }

    private static Bitmap upperLabel(Bitmap image) {
        int width = image.getWidth();
        int height = image.getHeight();
        Bitmap band = Bitmap.createBitmap(900, Math.round(900f * height * .62f / width), Bitmap.Config.ARGB_8888);
        Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG);
        ColorMatrix gray = new ColorMatrix();
        gray.setSaturation(0);
        gray.postConcat(new ColorMatrix(new float[] {
            1.35f, 0, 0, 0, -43, 0, 1.35f, 0, 0, -43, 0, 0, 1.35f, 0, -43, 0, 0, 0, 1, 0
        }));
        paint.setColorFilter(new ColorMatrixColorFilter(gray));
        new Canvas(band).drawBitmap(image, new Rect(0, 0, width, Math.round(height * .62f)),
            new Rect(0, 0, band.getWidth(), band.getHeight()), paint);
        return band;
    }

    private static Bitmap decode(String data) {
        try {
            byte[] bytes = Base64.decode(data.substring(JPEG_PREFIX.length()), Base64.NO_WRAP);
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            if (!"image/jpeg".equals(bounds.outMimeType) || bounds.outWidth < 64 || bounds.outHeight < 64
                    || bounds.outWidth > 1800 || bounds.outHeight > 1800) return null;
            return BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }

    private JSONObject loadBarcodes() {
        try (InputStream source = web.getContext().getAssets().open("web/barcodes.json")) {
            ByteArrayOutputStream data = new ByteArrayOutputStream();
            byte[] buffer = new byte[1024];
            int count;
            while ((count = source.read(buffer)) != -1) data.write(buffer, 0, count);
            return new JSONObject(new String(data.toByteArray(), StandardCharsets.UTF_8));
        } catch (IOException | JSONException ignored) {
            return new JSONObject();
        }
    }

    private void finish(String stage, String value, String text) {
        int id = request;
        request = -1;
        reply(id, stage, value, text);
    }

    private void reply(int id, String stage, String value, String text) {
        if (closed || id < 0) return;
        try {
            JSONObject data = new JSONObject();
            data.put("id", id);
            data.put("stage", stage);
            data.put("value", value == null ? JSONObject.NULL : value);
            data.put("text", text == null ? JSONObject.NULL : text);
            web.evaluateJavascript("window.dispatchEvent(new MessageEvent('monster-camera',{data:"
                + data + "}))", null);
        } catch (JSONException ignored) {
            // A result contains only an ID and strings from the camera pipeline.
        }
    }

    @Override public void close() {
        closed = true;
        worker.shutdownNow();
    }
}
