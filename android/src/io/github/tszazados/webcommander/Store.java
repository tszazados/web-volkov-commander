package io.github.tszazados.webcommander;

import android.content.Context;
import android.content.SharedPreferences;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** A párosított gépek; csak ez az app fér hozzájuk, és mentésbe sem kerülnek. */
final class Store {
    static final class Computer {
        String name, server, secret, device;
        Box box() throws GeneralSecurityException { return new Box(server, Box.unbase(secret), device); }
    }

    private static SharedPreferences preferences(Context context) {
        return context.getApplicationContext().getSharedPreferences("computers", Context.MODE_PRIVATE);
    }

    static synchronized List<Computer> computers(Context context) {
        List<Computer> result = new ArrayList<>();
        try {
            JSONArray list = new JSONArray(preferences(context).getString("list", "[]"));
            for (int i = 0; i < list.length(); i++) {
                JSONObject item = list.getJSONObject(i);
                Computer computer = new Computer();
                computer.name = item.getString("name");
                computer.server = item.getString("server");
                computer.secret = item.getString("secret");
                computer.device = item.getString("device");
                result.add(computer);
            }
        } catch (JSONException e) {
            // sérült: mintha nem lenne párosítva
        }
        return result;
    }

    private static void save(Context context, List<Computer> computers) {
        JSONArray list = new JSONArray();
        try {
            for (Computer computer : computers) {
                list.put(new JSONObject().put("name", computer.name).put("server", computer.server)
                    .put("secret", computer.secret).put("device", computer.device));
            }
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        preferences(context).edit().putString("list", list.toString()).commit();
    }

    static synchronized void add(Context context, String name, String server, String secret) {
        List<Computer> computers = computers(context);
        computers.removeIf(old -> old.secret.equals(secret));
        byte[] device = new byte[8];
        new SecureRandom().nextBytes(device);
        Computer computer = new Computer();
        computer.name = name;
        computer.server = server;
        computer.secret = secret;
        computer.device = Box.hex(device);
        computers.add(computer);
        save(context, computers);
    }

    static synchronized void remove(Context context, String device) {
        List<Computer> computers = computers(context);
        computers.removeIf(old -> old.device.equals(device));
        save(context, computers);
        preferences(context).edit().remove("last " + device).apply();
    }

    static long last(Context context, String device) { return preferences(context).getLong("last " + device, 0); }

    static void last(Context context, String device, long number) {
        preferences(context).edit().putLong("last " + device, number).apply();
    }

    static boolean receiving(Context context) { return preferences(context).getBoolean("receive", true); }

    static void receiving(Context context, boolean on) { preferences(context).edit().putBoolean("receive", on).commit(); }
}
