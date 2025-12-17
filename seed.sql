-- Ajout d'utilisateurs
INSERT INTO users (name, email, role_id)
VALUES
('Jassem Admin', 'jassem@admin.com', (SELECT id FROM roles WHERE name = 'admin')),
('Alice Client', 'alice@client.com', (SELECT id FROM roles WHERE name = 'customer')),
('Bob Testeur', 'bob@test.com', (SELECT id FROM roles WHERE name = 'customer'))
ON CONFLICT (email) DO NOTHING;

-- Ajout de produits
INSERT INTO products (name, price, description, category_id)
VALUES
('MacBook Pro', 2500.00, 'Puissant laptop pour développeurs', (SELECT id FROM categories WHERE name = 'electronics')),
('iPhone 15', 999.00, 'Smartphone dernière génération', (SELECT id FROM categories WHERE name = 'electronics')),
('The Pragmatic Programmer', 45.00, 'Livre essentiel pour coder', (SELECT id FROM categories WHERE name = 'books')),
('Casque Sony', 250.00, 'Casque à réduction de bruit', (SELECT id FROM categories WHERE name = 'electronics'))
ON CONFLICT DO NOTHING;
