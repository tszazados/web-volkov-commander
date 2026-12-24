package io.github.tszazados.webcommander;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** A szerveren lévő postaláda (commander/clip/box.php); ugyanaz, mint a segédprogramban a phone.go. */
final class Box {
    static final int LIMIT = 20 << 20;

    static final class Refused extends IOException {
        final int status;
        Refused(int status, String message) { super(message); this.status = status; }
    }

    static final class Item {
        long number;
        String type; // null: nincs új, vagy nem nekünk szól
        byte[] data;
    }

    private final String server, channel, auth, device;
    private final byte[] key;
    private volatile HttpURLConnection waiting;

    Box(String server, byte[] secret, String device) throws GeneralSecurityException {
        this.server = server;
        this.device = device;
        channel = hex(derive(secret, "channel", 16));
        auth = hex(derive(secret, "auth", 32));
        key = derive(secret, "data", 32);
    }

    /** A párosítás: a QR-kód kulcsával az egyszer elvihető ajánlat. Az eredmény JSON: secret, name. */
    static String takeOffer(String server, byte[] once) throws IOException, GeneralSecurityException {
        HttpURLConnection connection = connect(server + "box.php?a=offer", 30_000);
        try {
            connection.setRequestProperty("X-Clip-Offer", hex(derive(once, "offer id", 16)));
            send(connection, new byte[0]);
            byte[] sealed = read(connection.getInputStream(), 1 << 16);
            return new String(open(derive(once, "offer key", 32), sealed, "offer"), StandardCharsets.UTF_8);
        } finally {
            connection.disconnect();
        }
    }

    void put(String type, byte[] data) throws IOException, GeneralSecurityException {
        byte[] header = ("{\"type\":\"" + type + "\",\"time\":" + System.currentTimeMillis() + "}\n").getBytes(StandardCharsets.UTF_8);
        byte[] plain = Arrays.copyOf(header, header.length + data.length);
        System.arraycopy(data, 0, plain, header.length, data.length);
        HttpURLConnection connection = connect(server + "box.php?a=put", 60_000);
        try {
            identify(connection);
            send(connection, seal(key, plain, "clip " + device));
        } finally {
            connection.disconnect();
        }
    }

    /** Megvárja a következő tartalmat; a szerver kb. fél perc után üresen válaszol. */
    Item await(long after) throws IOException {
        Item item = new Item();
        item.number = after;
        HttpURLConnection connection = connect(server + "box.php?a=wait&after=" + after, 60_000);
        waiting = connection;
        try {
            identify(connection);
            if (send(connection, new byte[0]) != 200) return item;
            String number = connection.getHeaderField("X-Clip-Number");
            if (number == null) throw new IOException("The server answered something else");
            item.number = Long.parseLong(number);
            byte[] sealed = read(connection.getInputStream(), LIMIT + (1 << 20));
            byte[] plain = open(key, sealed, "clip " + connection.getHeaderField("X-Clip-Device"));
            int end = 0;
            while (end < plain.length && plain[end] != '\n') end++;
            String header = new String(plain, 0, end, StandardCharsets.UTF_8);
            for (String type : new String[] {"text/plain", "image/png", "image/jpeg"}) {
                if (header.contains("\"" + type + "\"")) item.type = type;
            }
            item.data = Arrays.copyOfRange(plain, Math.min(end + 1, plain.length), plain.length);
            return item;
        } catch (GeneralSecurityException | NumberFormatException e) {
            item.type = null; // nem a mi kulcsunkkal készült
            return item;
        } finally {
            waiting = null;
            connection.disconnect();
        }
    }

    /** A várakozás megszakítása egy másik szálról. */
    void interrupt() {
        HttpURLConnection connection = waiting;
        if (connection != null) connection.disconnect();
    }

    private void identify(HttpURLConnection connection) {
        connection.setRequestProperty("X-Clip-Channel", channel);
        connection.setRequestProperty("X-Clip-Key", auth);
        connection.setRequestProperty("X-Clip-Device", device);
    }

    private static HttpURLConnection connect(String address, int wait) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
        connection.setConnectTimeout(15_000);
        connection.setReadTimeout(wait);
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setRequestMethod("POST");
        connection.setRequestProperty("Content-Type", "application/octet-stream");
        connection.setDoOutput(true);
        return connection;
    }

    private static int send(HttpURLConnection connection, byte[] body) throws IOException {
        connection.setFixedLengthStreamingMode(body.length);
        try (OutputStream output = connection.getOutputStream()) {
            output.write(body);
        }
        int status = connection.getResponseCode();
        if (status == 404) throw new Refused(status, "This code was already used or has expired; show a new one");
        if (status == 403) throw new Refused(status, "The computer doesn't know this phone any more; connect it again");
        if (status == 413) throw new Refused(status, "Too large");
        if (status >= 300) throw new Refused(status, "The server answered " + status);
        return status;
    }

    static byte[] read(InputStream input, int limit) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[1 << 16];
        for (int count; (count = input.read(buffer)) > 0; ) {
            output.write(buffer, 0, count);
            if (output.size() > limit) throw new IOException("Too large");
        }
        return output.toByteArray();
    }

    // HKDF-SHA256, üres sóval
    static byte[] derive(byte[] secret, String purpose, int size) throws GeneralSecurityException {
        byte[] extracted = hmac(new byte[32], secret);
        byte[] info = ("commander clip " + purpose).getBytes(StandardCharsets.UTF_8);
        byte[] input = Arrays.copyOf(info, info.length + 1);
        input[info.length] = 1;
        return Arrays.copyOf(hmac(extracted, input), size); // legfeljebb 32 bájt kell, egy kör elég
    }

    private static byte[] hmac(byte[] key, byte[] data) throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        return mac.doFinal(data);
    }

    static byte[] seal(byte[] key, byte[] plain, String context) throws GeneralSecurityException {
        byte[] nonce = new byte[12];
        new SecureRandom().nextBytes(nonce);
        byte[] sealed = cipher(Cipher.ENCRYPT_MODE, key, nonce, context).doFinal(plain);
        byte[] result = Arrays.copyOf(nonce, nonce.length + sealed.length);
        System.arraycopy(sealed, 0, result, nonce.length, sealed.length);
        return result;
    }

    static byte[] open(byte[] key, byte[] sealed, String context) throws GeneralSecurityException {
        if (sealed.length < 28) throw new GeneralSecurityException("Too short");
        return cipher(Cipher.DECRYPT_MODE, key, Arrays.copyOf(sealed, 12), context).doFinal(sealed, 12, sealed.length - 12);
    }

    private static Cipher cipher(int mode, byte[] key, byte[] nonce, String context) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(mode, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, nonce));
        cipher.updateAAD(context.getBytes(StandardCharsets.UTF_8));
        return cipher;
    }

    static String hex(byte[] data) {
        StringBuilder text = new StringBuilder();
        for (byte value : data) text.append(String.format("%02x", value));
        return text.toString();
    }

    static byte[] unbase(String text) { return Base64.getUrlDecoder().decode(text); }
}
