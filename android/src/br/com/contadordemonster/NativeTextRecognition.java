package br.com.contadordemonster;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.Base64;
import android.webkit.WebView;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import org.json.JSONException;
import org.json.JSONObject;

final class NativeTextRecognition implements AutoCloseable {
    private static final int MAX_JPEG_LENGTH = 2800000;
    private static final int MAX_DIMENSION = 2000;
    private static final String JPEG_PREFIX = "data:image/jpeg;base64,";
    private final ExecutorService decoder = Executors.newSingleThreadExecutor();
    private TextRecognizer recognizer;
    // Accessed on the activity's UI thread.
    private boolean busy;
    private boolean closed;

    NativeTextRecognition(WebView web, String origin) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "MonsterTextRecognition",
                Collections.singleton(origin), (view, message, source, mainFrame, reply) -> {
                    if (mainFrame && !closed && message.getType() == WebMessageCompat.TYPE_STRING) {
                        onMessage(view, message.getData(), reply);
                    }
                });
        }
    }

    private void onMessage(WebView web, String message, JavaScriptReplyProxy reply) {
        if (message == null || message.length() > MAX_JPEG_LENGTH) return;
        if ("warmup".equals(message)) {
            warmUp();
            return;
        }
        JSONObject request;
        try {
            request = new JSONObject(message);
        } catch (JSONException ignored) {
            return;
        }

        int id = request.optInt("id", -1);
        if (id < 0) return;
        String jpeg = request.optString("image", "");
        if (busy || !jpeg.startsWith(JPEG_PREFIX)) {
            send(reply, id, null);
            return;
        }

        busy = true;
        decoder.execute(() -> {
            Bitmap bitmap = decode(jpeg.substring(JPEG_PREFIX.length()));
            web.post(() -> {
                if (closed || bitmap == null) {
                    if (bitmap != null) bitmap.recycle();
                    finish(reply, id, null);
                    return;
                }
                recognize(bitmap, reply, id);
            });
        });
    }

    private void warmUp() {
        if (recognizer != null) return;
        Bitmap sample = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888);
        try {
            recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
            recognizer.process(InputImage.fromBitmap(sample, 0))
                .addOnCompleteListener(task -> sample.recycle());
        } catch (RuntimeException ignored) {
            sample.recycle();
        }
    }

    private static Bitmap decode(String base64) {
        try {
            byte[] bytes = Base64.decode(base64, Base64.NO_WRAP);
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            if (!"image/jpeg".equals(bounds.outMimeType) || bounds.outWidth <= 0 || bounds.outHeight <= 0
                    || bounds.outWidth > MAX_DIMENSION || bounds.outHeight > MAX_DIMENSION) return null;
            return BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }

    private void recognize(Bitmap bitmap, JavaScriptReplyProxy reply, int id) {
        readPhoto(bitmap, text -> {
            try {
                finish(reply, id, text);
            } finally {
                bitmap.recycle();
            }
        });
    }

    void readPhoto(Bitmap bitmap, Consumer<String> completion) {
        try {
            if (recognizer == null) {
                recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
            }
            recognizer.process(InputImage.fromBitmap(bitmap, 0)).addOnCompleteListener(task ->
                completion.accept(task.isSuccessful() ? task.getResult().getText() : null));
        } catch (RuntimeException ignored) {
            completion.accept(null);
        }
    }

    private void finish(JavaScriptReplyProxy reply, int id, String text) {
        busy = false;
        if (!closed) send(reply, id, text);
    }

    private static void send(JavaScriptReplyProxy reply, int id, String text) {
        JSONObject response = new JSONObject();
        try {
            response.put("id", id);
            response.put("text", text == null ? JSONObject.NULL : text);
            reply.postMessage(response.toString());
        } catch (JSONException | IllegalStateException ignored) {
            // The caller can fall back to its existing recognizer after timeout.
        }
    }

    @Override
    public void close() {
        closed = true;
        decoder.shutdownNow();
        if (recognizer != null) recognizer.close();
    }
}
