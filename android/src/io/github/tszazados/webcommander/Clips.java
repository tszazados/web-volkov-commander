package io.github.tszazados.webcommander;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.ImageDecoder;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** A telefon vágólapja és a küldés. */
final class Clips {
    private static final ExecutorService sender = Executors.newSingleThreadExecutor();
    private static final Handler screen = new Handler(Looper.getMainLooper());
    private static final int SIDE = 8192; // ennél nagyobb képet kicsinyítünk

    static void toast(Context context, String text) {
        Context app = context.getApplicationContext();
        screen.post(() -> Toast.makeText(app, text, Toast.LENGTH_SHORT).show());
    }

    /** A gépről jött tartalom a vágólapra; írni a háttérből is szabad. */
    static void set(Context context, String type, byte[] data) throws IOException {
        ClipData clip;
        if (type.equals("text/plain")) {
            clip = ClipData.newPlainText("PC", new String(data, StandardCharsets.UTF_8));
        } else {
            Uri uri = ImageProvider.store(context, type, data);
            clip = new ClipData("PC", new String[] {type}, new ClipData.Item(uri));
        }
        context.getSystemService(ClipboardManager.class).setPrimaryClip(clip);
    }

    static void sendText(Context context, CharSequence text) {
        if (text == null || text.length() == 0) toast(context, "There is nothing to send");
        else send(context, "text/plain", text.toString().getBytes(StandardCharsets.UTF_8));
    }

    /**
     * Kép küldése. A PNG változatlanul megy; a többi JPEG lesz, a helyes állásában és a helyadatok nélkül.
     * Háttérszálon hívandó, amíg az activity él: addig olvasható az uri.
     */
    static void sendImage(Context context, Uri uri) {
        try {
            byte[] data;
            try (InputStream input = context.getContentResolver().openInputStream(uri)) {
                if (input == null) throw new IOException("Can't open the image");
                data = Box.read(input, 100 << 20);
            }
            boolean png = data.length > 8 && data[0] == (byte) 0x89 && data[1] == 'P' && data[2] == 'N' && data[3] == 'G';
            if (!png || data.length > Box.LIMIT) {
                Bitmap picture = ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(data)), (decoder, info, source) -> {
                    decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                    int side = Math.max(info.getSize().getWidth(), info.getSize().getHeight());
                    if (side > SIDE) decoder.setTargetSampleSize((side + SIDE - 1) / SIDE);
                });
                ByteArrayOutputStream output = new ByteArrayOutputStream();
                picture.compress(Bitmap.CompressFormat.JPEG, 92, output);
                data = output.toByteArray();
                png = false;
            }
            send(context, png ? "image/png" : "image/jpeg", data);
        } catch (IOException | SecurityException | OutOfMemoryError e) {
            toast(context, "Can't read the image");
        }
    }

    private static void send(Context context, String type, byte[] data) {
        Context app = context.getApplicationContext();
        List<Store.Computer> computers = Store.computers(app);
        if (computers.isEmpty()) {
            toast(app, "Connect a computer first");
            return;
        }
        if (data.length > (type.equals("text/plain") ? 4 << 20 : Box.LIMIT)) {
            toast(app, "Too large to send");
            return;
        }
        sender.execute(() -> {
            String problem = null;
            for (Store.Computer computer : computers) {
                try {
                    computer.box().put(type, data);
                } catch (Exception e) {
                    problem = e instanceof Box.Refused ? e.getMessage() : "Can't reach the server";
                }
            }
            toast(app, problem == null ? "Sent to the computer" : problem);
        });
    }

    static void write(File file, byte[] data) throws IOException {
        try (OutputStream output = new FileOutputStream(file)) {
            output.write(data);
        }
    }
}
