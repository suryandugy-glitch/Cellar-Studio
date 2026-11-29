package io.cellar.web;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import io.cellar.Checker;
import io.cellar.Contract;
import io.cellar.FilesEx;
import io.cellar.InputError;
import io.cellar.Json;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;

/** Stateless Java CSV verification for container-hosted HTTP functions.
 * Does not persist customer CSV values or expose the stateful local workspace.
 */
public final class JavaCheckApi {
    private static final int MAX_BODY = 9 * 1024 * 1024;
    private static final Semaphore CHECK_SLOTS = new Semaphore(4);
    private JavaCheckApi() {}

    public static HttpServer create(int port) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("0.0.0.0", port), 32);
        server.setExecutor(Executors.newFixedThreadPool(8, task -> {
            Thread worker = new Thread(task, "cellar-java-check");
            worker.setDaemon(true);
            return worker;
        }));
        server.createContext("/api/java/health", JavaCheckApi::handleHealth);
        server.createContext("/api/java/check", JavaCheckApi::handleCheck);
        return server;
    }

    public static void main(String[] args) throws IOException {
        int port = Integer.parseInt(System.getenv().getOrDefault("PORT", "8080"));
        HttpServer server = create(port);
        server.start();
        System.out.println("Cellar Java compatibility service ready on port " + port);
    }

    private static void handleHealth(HttpExchange exchange) throws IOException {
        if (!exchange.getRequestURI().getRawPath().equals("/api/java/health")) { respond(exchange, 404, Json.map("error", "Not found.")); return; }
        if (!exchange.getRequestMethod().equals("GET")) { respond(exchange, 405, Json.map("error", "Method not allowed.")); return; }
        respond(exchange, 200, Json.map("status", "ok", "runtime", "java"));
    }

    private static void handleCheck(HttpExchange exchange) throws IOException {
        if (!exchange.getRequestURI().getRawPath().equals("/api/java/check")) { respond(exchange, 404, Json.map("error", "Not found.")); return; }
        if (!exchange.getRequestMethod().equals("POST")) { respond(exchange, 405, Json.map("error", "Method not allowed.")); return; }
        String type = exchange.getRequestHeaders().getFirst("Content-Type");
        if (type == null || !type.split(";", 2)[0].trim().equalsIgnoreCase("application/json")) {
            respond(exchange, 415, Json.map("error", "Use application/json.")); return;
        }
        if (!CHECK_SLOTS.tryAcquire()) { respond(exchange, 503, Json.map("error", "Checker busy. Try again shortly.")); return; }
        try {
            byte[] body = exchange.getRequestBody().readNBytes(MAX_BODY + 1);
            if (body.length > MAX_BODY) { respond(exchange, 413, Json.map("error", "Request too large.")); return; }
            Map<String,Object> request = Json.object(Json.parse(FilesEx.decode(body)));
            if (!(request.get("contract") instanceof String contract) || !(request.get("csv") instanceof String csv))
                throw new InputError("contract and csv must be strings.");
            if (contract.getBytes(StandardCharsets.UTF_8).length > 1024 * 1024 || csv.getBytes(StandardCharsets.UTF_8).length > 8 * 1024 * 1024)
                throw new InputError("Contract or CSV exceeds the allowed size.");
            if (request.containsKey("advisory") && !(request.get("advisory") instanceof Boolean))
                throw new InputError("advisory must be boolean.");
            for (String key : request.keySet()) if (!key.equals("contract") && !key.equals("csv") && !key.equals("advisory"))
                throw new InputError("Unknown request property.");
            respond(exchange, 200, Checker.check(Contract.parse(contract), csv, Boolean.TRUE.equals(request.get("advisory"))));
        } catch (InputError e) {
            respond(exchange, 400, Json.map("error", e.getMessage()));
        } catch (Exception e) {
            System.err.println("Java check request failed: " + e.getClass().getSimpleName());
            respond(exchange, 500, Json.map("error", "Unable to check this export."));
        } finally {
            CHECK_SLOTS.release();
        }
    }

    private static void respond(HttpExchange exchange, int status, Object body) throws IOException {
        byte[] bytes = Json.write(body).getBytes(StandardCharsets.UTF_8);
        var h = exchange.getResponseHeaders();
        h.set("Content-Type", "application/json; charset=utf-8");
        h.set("Cache-Control", "no-store");
        h.set("X-Content-Type-Options", "nosniff");
        h.set("Referrer-Policy", "no-referrer");
        h.set("X-Frame-Options", "DENY");
        h.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
        exchange.sendResponseHeaders(status, bytes.length);
        try (var out = exchange.getResponseBody()) { out.write(bytes); }
        exchange.close();
    }
}
