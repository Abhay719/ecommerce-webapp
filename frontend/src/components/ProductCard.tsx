import React, { useState } from 'react';
import type { Product } from '../types';
import { useCart } from '../context/CartContext';
import { Star, Heart, Eye, ShoppingCart, Check } from 'lucide-react';

interface ProductCardProps {
  product: Product;
}

export const ProductCard: React.FC<ProductCardProps> = ({ product }) => {
  const { addToCart, toggleWishlist, isWishlisted, setActiveProduct } = useCart();
  const wishlisted = isWishlisted(product.id);
  const [justAdded, setJustAdded] = useState(false);
  const isOutOfStock = !product.inStock || product.stockCount <= 0;
  const isLowStock = !isOutOfStock && product.stockCount <= 15;

  const handleCardClick = () => {
    setActiveProduct(product);
  };

  const handleAddToCart = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isOutOfStock) return;
    addToCart(product, 1);
    setJustAdded(true);
    window.setTimeout(() => setJustAdded(false), 1400);
  };

  const handleWishlistToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    toggleWishlist(product.id);
  };

  return (
    <article className="product-card" onClick={handleCardClick}>
      <div className="product-image-container">
        <img
          src={product.image}
          alt={product.title}
          className="product-image"
          loading="lazy"
        />

        {/* Floating Badges */}
        <div className="product-badges">
          {product.discountPercentage && (
            <span className="badge badge-discount">{product.discountPercentage}% OFF</span>
          )}
          {product.isTrending && (
            <span className="badge badge-trending">Bestseller</span>
          )}
          {isLowStock && (
            <span className="badge badge-low-stock">Only {product.stockCount} left</span>
          )}
        </div>

        {/* Wishlist Button */}
        <button
          type="button"
          className={`wishlist-btn ${wishlisted ? 'active' : ''}`}
          onClick={handleWishlistToggle}
          title={wishlisted ? 'Remove from wishlist' : 'Save to wishlist'}
          aria-label={wishlisted ? 'Remove from wishlist' : 'Save to wishlist'}
        >
          <Heart size={16} fill={wishlisted ? 'currentColor' : 'none'} />
        </button>

        {/* Quick View Overlay on Hover */}
        <div className="image-overlay">
          <button
            type="button"
            className="quick-view-btn"
            onClick={(e) => {
              e.stopPropagation();
              setActiveProduct(product);
            }}
          >
            <Eye size={15} />
            <span>Quick View</span>
          </button>
        </div>
      </div>

      <div className="product-info">
        <div className="product-brand-row">
          <span className="product-brand">{product.brand}</span>
          <div className="product-rating">
            <Star size={12} className="star-icon" fill="currentColor" />
            <span className="rating-value">{product.rating}</span>
            <span className="reviews-count">({product.reviewsCount})</span>
          </div>
        </div>

        <h3 className="product-title">{product.title}</h3>

        <p className="product-desc-snippet">{product.description}</p>

        <div className="product-footer">
          <div className="product-pricing">
            <span className="current-price">${product.price.toFixed(2)}</span>
            {product.originalPrice && (
              <span className="original-price">${product.originalPrice.toFixed(2)}</span>
            )}
          </div>

          <button
            type="button"
            className={`add-to-cart-btn ${justAdded ? 'added' : ''}`}
            onClick={handleAddToCart}
            disabled={isOutOfStock}
            aria-label={`Add ${product.title} to cart`}
          >
            {isOutOfStock ? (
              <span>Sold Out</span>
            ) : justAdded ? (
              <>
                <Check size={14} strokeWidth={3} />
                <span>Added</span>
              </>
            ) : (
              <>
                <ShoppingCart size={14} />
                <span>Add to Cart</span>
              </>
            )}
          </button>
        </div>
      </div>
    </article>
  );
};
