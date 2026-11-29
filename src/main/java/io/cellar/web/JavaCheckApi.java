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
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;

/** Stateless Java CSV verification for container-hosted HTTP functions.
 * Does not persist customer CSV values or expose the stateful local workspace.
 */
public final class JavaCheckApi {
    private static final int MAX_BODY = 9 * 1024 * 1024;
    private static final int MAX_DIFF_BODY = 17 * 1024 * 1024;
    private static final Semaphore CHECK_SLOTS = new Semaphore(4);
    private static final RateLimiter RATE_LIMIT = new RateLimiter(2048);
    private JavaCheckApi() {}

    public static HttpServer create(int port) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("0.0.0.0", port), 32);
        server.setExecutor(Executors.newFixedThreadPool(8, task -> {
            Thread worker = new Thread(task, "cellar-java-check");
            worker.setDaemon(true);
            return worker;
        }));
        server.createContext("/api/java/health", JavaCheckApi::handleHealth);
        server.createContext("/api/java/capabilities", JavaCheckApi::handleCapabilities);
        server.createContext("/api/java/check", exchange -> handleOperation(exchange, "check"));
        server.createContext("/api/java/validate", exchange -> handleOperation(exchange, "validate"));
        server.createContext("/api/java/diff", exchange -> handleOperation(exchange, "diff"));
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

    private static void handleCapabilities(HttpExchange exchange) throws IOException {
        if (!exchange.getRequestURI().getRawPath().equals("/api/java/capabilities")) { respond(exchange, 404, Json.map("error", "Not found.")); return; }
        if (!exchange.getRequestMethod().equals("GET")) { respond(exchange, 405, Json.map("error", "Method not allowed.")); return; }
        respond(exchange, 200, Json.map("runtime", "java", "version", 1,
            "endpoints", List.of("/api/java/health", "/api/java/capabilities", "/api/java/validate", "/api/java/check", "/api/java/diff"),
            "maxContractBytes", 1024 * 1024, "maxCsvBytes", 8 * 1024 * 1024,
            "rowsStored", false, "scope", "stateless-contract-checker"));
    }

    private static void handleOperation(HttpExchange exchange, String operation) throws IOException {
        if (!exchange.getRequestURI().getRawPath().equals("/api/java/" + operation)) { respond(exchange, 404, Json.map("error", "Not found.")); return; }
        if (!exchange.getRequestMethod().equals("POST")) { respond(exchange, 405, Json.map("error", "Method not allowed.")); return; }
        String type = exchange.getRequestHeaders().getFirst("Content-Type");
        if (type == null || !type.split(";", 2)[0].trim().equalsIgnoreCase("application/json")) {
            respond(exchange, 415, Json.map("error", "Use application/json.")); return;
        }
        String client = exchange.getRemoteAddress().getAddress().getHostAddress();
        if (!RATE_LIMIT.allow(client, 40, 30)) { unavailable(exchange, 429, "Too many requests. Try again shortly."); return; }
        if (!CHECK_SLOTS.tryAcquire()) { unavailable(exchange, 503, "Checker busy. Try again shortly."); return; }
        try {
            int maxBody = operation.equals("diff") ? MAX_DIFF_BODY : MAX_BODY;
            byte[] body = exchange.getRequestBody().readNBytes(maxBody + 1);
            if (body.length > maxBody) { respond(exchange, 413, Json.map("error", "Request too large.")); return; }
            Map<String,Object> request = Json.object(Json.parse(FilesEx.decode(body)));
            String contract = field(request, "contract", 1024 * 1024);
            Contract compiled = Contract.parse(contract);
            Object result;
            if (operation.equals("validate")) {
                onlyKeys(request, "contract");
                int required = 0, typed = 0, keys = 0, allowed = 0, ordered = 0;
                for (var integration : compiled.integrations()) {
                    required += integration.required().size();
                    typed += integration.rules().size();
                    keys += integration.uniqueKeys().size();
                    if (!integration.allowed().isEmpty()) allowed++;
                    if (!integration.order().isEmpty()) ordered++;
                }
                result = Json.map("valid", true, "integrations", compiled.integrations().size(),
                    "requiredColumns", required, "fieldRules", typed, "uniqueKeyRules", keys,
                    "allowedColumnContracts", allowed, "orderedColumnContracts", ordered,
                    "checksRows", compiled.checksRows());
            } else if (operation.equals("check")) {
                onlyKeys(request, "contract", "csv", "advisory");
                if (request.containsKey("advisory") && !(request.get("advisory") instanceof Boolean))
                    throw new InputError("advisory must be boolean.");
                result = Checker.check(compiled, field(request, "csv", 8 * 1024 * 1024), Boolean.TRUE.equals(request.get("advisory")));
            } else {
                onlyKeys(request, "contract", "before", "after");
                result = Checker.diff(compiled, field(request, "before", 8 * 1024 * 1024), field(request, "after", 8 * 1024 * 1024));
            }
            respond(exchange, 200, result);
        } catch (InputError e) {
            respond(exchange, 400, Json.map("error", e.getMessage()));
        } catch (Exception e) {
            System.err.println("Java check request failed: " + e.getClass().getSimpleName());
            respond(exchange, 500, Json.map("error", "Unable to check this export."));
        } finally {
            CHECK_SLOTS.release();
        }
    }

    private static String field(Map<String,Object> request, String key, int maxBytes) {
        if (!(request.get(key) instanceof String value)) throw new InputError(key + " must be a string.");
        if (value.getBytes(StandardCharsets.UTF_8).length > maxBytes) throw new InputError(key + " exceeds the allowed size.");
        return value;
    }

    private static void onlyKeys(Map<String,Object> request, String... names) {
        for (String key : request.keySet()) if (!List.of(names).contains(key)) throw new InputError("Unknown request property.");
    }

    private static void unavailable(HttpExchange exchange, int status, String message) throws IOException {
        exchange.getResponseHeaders().set("Retry-After", "2");
        respond(exchange, status, Json.map("error", message));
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
