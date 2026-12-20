package com.acme.orders;

import com.acme.orders.OrderService;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/orders")
public class OrderController {
    @GetMapping("/{id}")
    public String get(@PathVariable String id) { return ""; }

    @DeleteMapping("/{id}")
    public void remove(@PathVariable String id) {}
}
